//! Local SQLite score library, decomposed by responsibility:
//! - `lib.rs`: `Library` handle, schema migrations, read-only guard, and entry point re-exports.
//! - `query.rs`: read-only queries, search/FTS filtering, song navigation, and category counts.
//! - `edits.rs`: single-transaction score and category writes (import, edit, backing bind, delete).
//! - `media.rs`: content-addressed media asset storage, SHA-256 verification, and `CreatedAssets` rollback.
//! - Maintenance & domain submodules: `history`, `backup`, `snapshots`, `media_cleanup`,
//!   `directory_copy`, `legacy*`, `custom_chords`, `notebook`, `drill_progress`, `real_song`, `deck_bridge`.

mod backup;
mod custom_chords;
mod deck_bridge;
mod directory_copy;
mod drill_progress;
mod edits;
mod history;
mod legacy;
mod legacy_backing;
mod legacy_migrate;
mod media;
mod media_cleanup;
mod notebook;
mod query;
mod query_nav;
mod real_song;
mod snapshots;
mod validate;

pub use backup::BackupSummary;
pub use custom_chords::LibraryCustomChord;
pub use deck_bridge::DeckBackingSettings;
pub use drill_progress::DrillProgress;
pub use edits::CategoryChange;
pub use history::{HistoryAction, HistoryState, ScoreState};
pub use legacy::{
    LegacyDrillLog, LegacyImport, read_legacy_drill_log, read_legacy_drill_log_in,
    read_legacy_theory_notes, read_legacy_theory_notes_in,
};
pub use legacy_backing::{
    LegacyBackingImport, lookup_probed_duration, probe_legacy_backing_durations,
};
pub use legacy_migrate::{
    LegacyLibraryDetection, LegacyMigrationReport, LegacyPreferences, PreparedLegacyMigration,
    detect_legacy_wpf_library_in, prepare_legacy_directory_migration,
};
pub use media_cleanup::{MediaCleanupPreview, MediaCleanupResult};
pub use notebook::NotebookCard;
pub use query::{CategoryCount, LibrarySort, ScoreMeta, SongNavigation, Summary};
pub use real_song::{
    MAX_DECK_AUDIO_BYTES, RealSongSettings, RealSongTrack, read_verified_real_song_audio,
};
pub use snapshots::LibrarySnapshot;

pub(crate) use edits::{insert_song, search_text};
pub(crate) use media::{
    CreatedAssets, hex_digest, store_asset_bytes, store_audio, table_exists, verify_file_sha256,
};

use rusqlite::{Connection, OpenFlags, TransactionBehavior};
use std::{
    error::Error,
    fmt, fs,
    path::{Path, PathBuf},
};
use stringnote_score::PracticePack;

type Result<T> = std::result::Result<T, Box<dyn Error + Send + Sync>>;

/// Explicit typed error indicating the requested score row does not exist (or was deleted) in `songs`.
///
/// Only produced when looking up the target score row itself finds no matching row. Missing media
/// files, unrelated queries, lock conflicts, or decode errors must never return this error type.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ScoreNotFoundError {
    pub id: String,
}

impl ScoreNotFoundError {
    pub fn new(id: impl Into<String>) -> Self {
        Self { id: id.into() }
    }
}

impl fmt::Display for ScoreNotFoundError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("曲谱不存在或已删除。")
    }
}

impl Error for ScoreNotFoundError {}
const CATEGORY_MIGRATION: &str = "
CREATE TABLE library_categories (label TEXT PRIMARY KEY COLLATE NOCASE);
UPDATE schema_meta SET value = '3' WHERE key = 'version';";

pub struct Library {
    directory: PathBuf,
    conn: Connection,
    assets: PathBuf,
    read_only: bool,
}

pub struct Entry {
    pub id: String,
    pub revision: i64,
    pub pack: PracticePack,
    pub history: HistoryState,
    pub audio_path: Option<PathBuf>,
}

const SCHEMA: &str = "
CREATE TABLE schema_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
INSERT INTO schema_meta VALUES ('version', '1');
CREATE TABLE media_assets (sha256 TEXT PRIMARY KEY, size INTEGER NOT NULL);
CREATE TABLE songs (
    row_id INTEGER PRIMARY KEY,
    id TEXT NOT NULL UNIQUE,
    revision INTEGER NOT NULL DEFAULT 0,
    title TEXT NOT NULL,
    artist TEXT NOT NULL,
    category TEXT NOT NULL,
    search_text TEXT NOT NULL,
    content_json TEXT NOT NULL,
    audio_sha256 TEXT REFERENCES media_assets(sha256),
    backing_json TEXT,
    legacy_id TEXT UNIQUE
);
CREATE VIRTUAL TABLE songs_fts USING fts5(
    search_text, content='songs', content_rowid='row_id', tokenize='trigram'
);
CREATE TRIGGER songs_insert AFTER INSERT ON songs BEGIN
    INSERT INTO songs_fts(rowid, search_text) VALUES (new.row_id, new.search_text);
END;
CREATE TRIGGER songs_update AFTER UPDATE OF search_text ON songs BEGIN
    INSERT INTO songs_fts(songs_fts, rowid, search_text) VALUES ('delete', old.row_id, old.search_text);
    INSERT INTO songs_fts(rowid, search_text) VALUES (new.row_id, new.search_text);
END;";

impl Library {
    pub fn open(directory: &Path) -> Result<Self> {
        Self::open_writable(directory, true)
    }

    /// Open a routed library without creating a replacement database on a missing drive.
    pub fn open_existing(directory: &Path) -> Result<Self> {
        Self::open_writable(directory, false)
    }

    /// Browse an old copy without initializing/migrating its schema or writing contents.
    pub fn open_read_only(directory: &Path) -> Result<Self> {
        let conn = Connection::open_with_flags(
            directory.join("stringnote.db"),
            OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX,
        )?;
        let version: String = conn.query_row(
            "SELECT value FROM schema_meta WHERE key = 'version'",
            [],
            |row| row.get(0),
        )?;
        if version != "3" {
            return Err("旧曲库副本的格式不支持只读浏览。".into());
        }
        Ok(Self {
            directory: directory.to_path_buf(),
            conn,
            assets: directory.join("assets"),
            read_only: true,
        })
    }

    pub fn is_read_only(&self) -> bool {
        self.read_only
    }

    fn ensure_writable(&self) -> Result<()> {
        if self.read_only {
            return Err("当前是只读旧曲库副本，未保存更改。请重新连接原曲库并重启，或在设置中从旧副本恢复到新目录。".into());
        }
        Ok(())
    }

    fn open_writable(directory: &Path, allow_create: bool) -> Result<Self> {
        if allow_create {
            fs::create_dir_all(directory)?;
        }
        let db_path = directory.join("stringnote.db");
        let mut conn = if allow_create {
            Connection::open(db_path)?
        } else {
            Connection::open_with_flags(
                db_path,
                OpenFlags::SQLITE_OPEN_READ_WRITE | OpenFlags::SQLITE_OPEN_NO_MUTEX,
            )?
        };
        let assets = directory.join("assets");
        fs::create_dir_all(&assets)?;
        conn.pragma_update(None, "foreign_keys", true)?;
        let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let exists: bool = tx.query_row(
            "SELECT EXISTS(SELECT 1 FROM sqlite_schema WHERE name = 'schema_meta')",
            [],
            |row| row.get(0),
        )?;
        let version = if exists {
            let version: String = tx.query_row(
                "SELECT value FROM schema_meta WHERE key = 'version'",
                [],
                |row| row.get(0),
            )?;
            version
        } else {
            if !allow_create {
                return Err("原曲库数据库缺少有效结构，未重新初始化。".into());
            }
            tx.execute_batch(SCHEMA)?;
            "1".to_owned()
        };
        match version.as_str() {
            "1" => {
                tx.execute_batch(history::MIGRATION)?;
                tx.execute_batch(CATEGORY_MIGRATION)?;
            }
            "2" => tx.execute_batch(CATEGORY_MIGRATION)?,
            "3" => {}
            _ => return Err("不支持此版本的弦笺实验曲库。".into()),
        }
        tx.execute_batch(history::BPM_SCHEMA)?;
        tx.execute_batch(notebook::NOTEBOOK_SCHEMA)?;
        tx.execute_batch(custom_chords::CUSTOM_CHORDS_SCHEMA)?;
        tx.execute_batch(drill_progress::DRILL_SCHEMA)?;
        tx.execute_batch(real_song::DECK_SCHEMA)?;
        tx.execute_batch(query_nav::QUERY_INDEX_SCHEMA)?;
        tx.commit()?;
        conn.pragma_update(None, "journal_mode", "WAL")?;
        Ok(Self {
            directory: directory.to_path_buf(),
            conn,
            assets,
            read_only: false,
        })
    }
}
