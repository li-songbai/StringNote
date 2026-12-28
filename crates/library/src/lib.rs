mod backup;
mod custom_chords;
mod deck_bridge;
mod directory_copy;
mod drill_progress;
mod history;
mod legacy;
mod legacy_backing;
mod legacy_migrate;
mod media_cleanup;
mod notebook;
mod real_song;
mod snapshots;

pub use backup::BackupSummary;
pub use custom_chords::LibraryCustomChord;
pub use drill_progress::DrillProgress;
pub use deck_bridge::DeckBackingSettings;
pub use history::{HistoryAction, HistoryState, ScoreState};
pub use legacy::{
    LegacyDrillLog, LegacyImport, read_legacy_drill_log, read_legacy_drill_log_in,
    read_legacy_theory_notes, read_legacy_theory_notes_in,
};
pub use legacy_backing::{LegacyBackingImport, lookup_probed_duration, probe_legacy_backing_durations};
pub use legacy_migrate::{
    LegacyLibraryDetection, LegacyMigrationReport, LegacyPreferences, PreparedLegacyMigration,
    detect_legacy_wpf_library_in, prepare_legacy_directory_migration,
};
pub use notebook::NotebookCard;
pub use media_cleanup::{MediaCleanupPreview, MediaCleanupResult};
pub use snapshots::LibrarySnapshot;
pub use real_song::{MAX_DECK_AUDIO_BYTES, RealSongSettings, RealSongTrack};
use rusqlite::{Connection, OpenFlags, OptionalExtension, Transaction, TransactionBehavior, params};
use serde::Serialize;
use sha2::{Digest, Sha256};
use std::{
    error::Error,
    fs,
    io::{Read, Write},
    path::{Path, PathBuf},
};
use stringnote_score::{BackingMetadata, PracticePack, Score, ScoreHeaderEdit, decode_json};
use tempfile::NamedTempFile;
use uuid::Uuid;

type Result<T> = std::result::Result<T, Box<dyn Error + Send + Sync>>;
const CATEGORY_LABEL: &str = "COALESCE(NULLIF(trim(category), ''), '未分类')";
const PROTECTED_CATEGORIES: [&str; 6] = ["弹唱", "指弹", "电吉他solo", "未分类", "全部", "收藏"];
const CATEGORY_MIGRATION: &str = "
CREATE TABLE library_categories (label TEXT PRIMARY KEY COLLATE NOCASE);
UPDATE schema_meta SET value = '3' WHERE key = 'version';";

pub struct Library {
    directory: PathBuf,
    conn: Connection,
    assets: PathBuf,
    read_only: bool,
}

#[derive(Serialize)]
pub struct Summary {
    pub has_backing: bool,
    pub backing_bytes: Option<i64>,
    pub legacy_updated_at: Option<String>,
    pub id: String,
    pub title: String,
    pub artist: String,
    pub category: String,
    pub favorite: bool,
    pub key: String,
    pub capo: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ScoreMeta {
    pub id: String,
    pub revision: i64,
    pub title: String,
    pub artist: String,
    pub category: String,
    pub favorite: bool,
    pub has_backing: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SongNavigation {
    pub total: usize,
    pub position: Option<usize>,
    pub prev_id: Option<String>,
    pub prev_title: Option<String>,
    pub next_id: Option<String>,
    pub next_title: Option<String>,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum LibrarySort {
    #[default]
    Recent,
    TitleAsc,
    BackingFirst,
}

#[derive(Serialize)]
pub struct CategoryCount {
    pub label: String,
    pub songs: i64,
    pub favorites: i64,
    pub backing: i64,
}

#[derive(Serialize)]
pub struct CategoryChange {
    pub affected: usize,
    pub current: Option<ScoreState>,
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
        tx.commit()?;
        conn.pragma_update(None, "journal_mode", "WAL")?;
        Ok(Self {
            directory: directory.to_path_buf(),
            conn,
            assets,
            read_only: false,
        })
    }

    pub fn import(&mut self, mut pack: PracticePack) -> Result<Entry> {
        self.ensure_writable()?;
        let id = Uuid::new_v4().simple().to_string();
        pack.score.set_id(&id);
        let tx = self
            .conn
            .transaction_with_behavior(TransactionBehavior::Immediate)?;
        let mut created = CreatedAssets::default();
        let hash = pack
            .audio
            .as_deref()
            .map(|bytes| store_audio(&tx, &self.assets, bytes, &mut created))
            .transpose()?;
        let backing = pack
            .backing
            .as_ref()
            .map(serde_json::to_string)
            .transpose()?;
        insert_song(
            &tx,
            &id,
            &pack.score,
            hash.as_deref(),
            backing.as_deref(),
            None,
        )?;
        tx.commit()?;
        created.commit();
        Ok(Entry {
            id,
            revision: 0,
            pack,
            history: HistoryState::default(),
            audio_path: hash.map(|hash| self.assets.join(hash)),
        })
    }

    pub fn duplicate_score(&mut self, source_id: &str, revision: i64) -> Result<Entry> {
        self.ensure_writable()?;
        let tx = self
            .conn
            .transaction_with_behavior(TransactionBehavior::Immediate)?;
        let (json, hash, backing): (String, Option<String>, Option<String>) = tx.query_row(
            "SELECT content_json, audio_sha256, backing_json FROM songs WHERE id = ?1 AND revision = ?2",
            params![source_id, revision],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
        ).optional()?.ok_or("曲谱已更新，请重新打开后复制。")?;
        let id = Uuid::new_v4().simple().to_string();
        let mut score: Score = decode_json(json.as_bytes())?;
        score.title = format!("{}（副本）", score.title);
        score.set_id(&id);
        insert_song(&tx, &id, &score, hash.as_deref(), backing.as_deref(), None)?;
        tx.commit()?;
        self.load_for_playback(&id)
    }

    pub fn delete_score(&mut self, id: &str, revision: i64) -> Result<()> {
        self.ensure_writable()?;
        let tx = self
            .conn
            .transaction_with_behavior(TransactionBehavior::Immediate)?;
        let (row_id, search_text): (i64, String) = tx
            .query_row(
                "DELETE FROM songs WHERE id = ?1 AND revision = ?2 RETURNING row_id, search_text",
                params![id, revision],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .optional()?
            .ok_or("曲谱已更新或删除，请刷新曲库。")?;
        tx.execute(
            "INSERT INTO songs_fts(songs_fts, rowid, search_text) VALUES ('delete', ?1, ?2)",
            params![row_id, search_text],
        )?;
        tx.commit()?;
        Ok(())
    }

    pub fn attach_backing(
        &mut self,
        id: &str,
        revision: i64,
        filename: &str,
        audio: Vec<u8>,
    ) -> Result<Entry> {
        self.ensure_writable()?;
        let tx = self
            .conn
            .transaction_with_behavior(TransactionBehavior::Immediate)?;
        let mut created = CreatedAssets::default();
        let (step, json) = history::current_score(&tx, id, revision)?;
        let score = decode_json(json.as_bytes())?;
        let metadata = BackingMetadata::for_audio(&score, filename, &audio)?;
        let hash = store_audio(&tx, &self.assets, &audio, &mut created)?;
        history::forget_bpm(&tx, id)?;
        tx.execute(
            "UPDATE songs SET audio_sha256 = ?2, backing_json = ?3, revision = revision + 1 WHERE id = ?1",
            params![id, hash, serde_json::to_string(&metadata)?],
        )?;
        let history = history::history_state(&tx, id, step)?;
        tx.commit()?;
        created.commit();
        Ok(Entry {
            id: id.into(),
            revision: revision + 1,
            history,
            audio_path: Some(self.assets.join(&hash)),
            pack: PracticePack {
                score,
                backing: Some(metadata),
                audio: Some(audio),
            },
        })
    }

    pub fn detach_backing(&mut self, id: &str, revision: i64) -> Result<Entry> {
        self.ensure_writable()?;
        let tx = self
            .conn
            .transaction_with_behavior(TransactionBehavior::Immediate)?;
        history::current_score(&tx, id, revision)?;
        let changed = tx.execute(
            "UPDATE songs SET audio_sha256 = NULL, backing_json = NULL, revision = revision + 1
             WHERE id = ?1 AND revision = ?2 AND audio_sha256 IS NOT NULL",
            params![id, revision],
        )?;
        if changed != 1 {
            return Err("当前曲谱没有可解除的伴奏。".into());
        }
        history::forget_bpm(&tx, id)?;
        // Keep the content-addressed asset: another score or real-song record may share it.
        tx.commit()?;
        self.load_for_playback(id)
    }

    pub fn save_practice_settings(
        &mut self,
        id: &str,
        revision: i64,
        bpm: i32,
        offset: f64,
        range: Option<(f64, f64)>,
        speed_ratio: Option<f64>,
    ) -> Result<(i64, BackingMetadata)> {
        self.ensure_writable()?;
        if speed_ratio.is_some_and(|speed| !(0.5..=1.5).contains(&speed)) {
            return Err("伴奏倍率须在 0.50x 至 1.50x 之间。".into());
        }
        if !(24..=240).contains(&bpm) {
            return Err("节拍须在 24–240 BPM。".into());
        }
        if !(-600.0..=36_000.0).contains(&offset) {
            return Err("同步偏移须在 -600 至 36000 秒之间。".into());
        }
        if range.is_some_and(|(a, b)| !a.is_finite() || !b.is_finite() || a < 0.0 || b < a + 0.1) {
            return Err("A/B 循环点至少相隔 0.1 秒，且不能为负数。".into());
        }
        let tx = self
            .conn
            .transaction_with_behavior(TransactionBehavior::Immediate)?;
        history::current_score(&tx, id, revision)?;
        let json: Option<String> = tx
            .query_row(
                "SELECT backing_json FROM songs WHERE id = ?1 AND audio_sha256 IS NOT NULL",
                [id],
                |row| row.get(0),
            )
            .optional()?
            .flatten();
        let json = json.ok_or("当前曲谱没有伴奏。")?;
        let mut backing: BackingMetadata = serde_json::from_str(&json)?;
        if backing.base_bpm != bpm {
            history::forget_bpm(&tx, id)?;
        }
        backing.base_bpm = bpm;
        if let Some(speed) = speed_ratio {
            backing.speed_ratio = Some((speed * 1000.0).round() / 1000.0);
        }
        backing.sync_offset_sec = (offset * 1000.0).round() / 1000.0;
        backing.loop_a_sec = range.map(|(a, _)| a);
        backing.loop_b_sec = range.map(|(_, b)| b);
        let updated = serde_json::to_string(&backing)?;
        let revision = if json != updated {
            tx.execute(
                "UPDATE songs SET backing_json = ?2, revision = revision + 1 WHERE id = ?1",
                params![id, updated],
            )?;
            revision + 1
        } else {
            revision
        };
        tx.commit()?;
        Ok((revision, backing))
    }

    pub fn edit_header(
        &mut self,
        id: &str,
        revision: i64,
        edit: ScoreHeaderEdit,
    ) -> Result<(ScoreState, Option<BackingMetadata>)> {
        self.ensure_writable()?;
        let next_bpm = match &edit {
            ScoreHeaderEdit::Bpm { value } if (24..=240).contains(&i32::from(*value)) => {
                Some(i32::from(*value))
            }
            _ => None,
        };
        let tx = self
            .conn
            .transaction_with_behavior(TransactionBehavior::Immediate)?;
        let mut previous_bpm = None;
        let state = Self::edit_with_snapshot(&tx, id, revision, |score| {
            previous_bpm = score.bpm();
            if !score.edit_header_changed(edit)? {
                return Ok(None);
            }
            Ok(Some(serde_json::to_string(score)?))
        })?;
        let mut backing = history::read_backing(&tx, id)?;
        if let (Some(metadata), Some(target)) = (&mut backing, next_bpm)
            && state.revision != revision
            && metadata.base_bpm == previous_bpm.unwrap_or(80)
            && metadata.base_bpm != target
        {
            tx.execute(
                "INSERT INTO history_bpm(song_id, step, previous, next) VALUES (?1, ?2, ?3, ?4)",
                params![id, state.history.step, metadata.base_bpm, target],
            )?;
            metadata.base_bpm = target;
            tx.execute(
                "UPDATE songs SET backing_json = ?2 WHERE id = ?1",
                params![id, serde_json::to_string(metadata)?],
            )?;
        }
        tx.commit()?;
        Ok((state, backing))
    }

    pub fn score_meta(&self, id: &str) -> Result<ScoreMeta> {
        let meta = self.conn.query_row(
            "SELECT id, revision, title, artist, trim(category),
                    COALESCE(json_extract(content_json, '$.Favorite') = 1, 0),
                    (audio_sha256 IS NOT NULL AND backing_json IS NOT NULL)
             FROM songs WHERE id = ?1",
            [id],
            |row| {
                Ok(ScoreMeta {
                    id: row.get(0)?,
                    revision: row.get(1)?,
                    title: row.get(2)?,
                    artist: row.get(3)?,
                    category: row.get(4)?,
                    favorite: row.get(5)?,
                    has_backing: row.get(6)?,
                })
            },
        )?;
        Ok(meta)
    }

    /// Titles needed for the local rehearsal order, without loading scores or activating audio.
    pub fn rehearsal_song_titles(&self, ids: &[String]) -> Result<Vec<(String, String)>> {
        if ids.len() > 60 || ids.iter().any(|id| id.len() != 32 || !id.bytes().all(|byte| byte.is_ascii_hexdigit())) {
            return Err("曲单曲目编号无效或超过 60 首。".into());
        }
        let mut query = self.conn.prepare_cached("SELECT title FROM songs WHERE id = ?1")?;
        let mut titles = Vec::with_capacity(ids.len());
        for id in ids {
            if let Some(title) = query.query_row([id], |row| row.get::<_, String>(0)).optional()? {
                titles.push((id.clone(), title));
            }
        }
        Ok(titles)
    }

    pub fn load(&self, id: &str) -> Result<Entry> {
        let mut entry = self.load_for_playback(id)?;
        entry.pack.audio = entry
            .audio_path
            .as_ref()
            .map(|path| -> Result<Vec<u8>> {
                if !path.is_file() {
                    return Err("伴奏文件缺失。".into());
                }
                Ok(fs::read(path)?)
            })
            .transpose()?;
        Ok(entry)
    }

    pub fn load_for_playback(&self, id: &str) -> Result<Entry> {
        let (revision, json, hash, backing, history): (i64, String, Option<String>, Option<String>, HistoryState) =
            self.conn.query_row(
                "SELECT revision, content_json, audio_sha256, backing_json,
                    EXISTS (SELECT 1 FROM song_history WHERE song_id = songs.id AND step = songs.history_step - 1),
                    EXISTS (SELECT 1 FROM song_history WHERE song_id = songs.id AND step = songs.history_step + 1),
                    history_step
                 FROM songs WHERE id = ?1",
                [id], |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?,
                    HistoryState { can_undo: row.get(4)?, can_redo: row.get(5)?, step: row.get(6)? })),
            )?;
        let audio_path = hash
            .map(|hash| -> Result<PathBuf> {
                if hash.len() != 64 || !hash.bytes().all(|byte| byte.is_ascii_hexdigit()) {
                    return Err("伴奏文件索引无效。".into());
                }
                Ok(self.assets.join(hash))
            })
            .transpose()?;
        let score = decode_json(json.as_bytes())?;
        let backing: Option<BackingMetadata> =
            backing.as_deref().map(serde_json::from_str).transpose()?;
        Ok(Entry {
            id: id.into(),
            revision,
            history,
            audio_path,
            pack: PracticePack {
                score,
                backing,
                audio: None,
            },
        })
    }

    pub fn export_score(&self, id: &str, revision: i64) -> Result<String> {
        history::current_score(&self.conn, id, revision).map(|(_, json)| json)
    }

    pub fn song_count(&self) -> Result<usize> {
        let count: i64 = self.conn.query_row("SELECT COUNT(*) FROM songs", [], |row| row.get(0))?;
        Ok(usize::try_from(count)?)
    }

    /// Read recent score content without loading or inspecting any attached audio.
    pub fn recent_scores_for_listening(&self, limit: usize) -> Result<Vec<Score>> {
        let mut stmt = self.conn.prepare("SELECT content_json FROM songs ORDER BY row_id DESC LIMIT ?1")?;
        let rows = stmt.query_map([limit.min(32) as i64], |row| row.get::<_, String>(0))?;
        let mut scores = Vec::new();
        for json in rows {
            if let Ok(score) = decode_json(json?.as_bytes()) {
                scores.push(score);
            }
        }
        Ok(scores)
    }

    pub fn search(&self, query: &str) -> Result<Vec<Summary>> {
        self.search_filtered(query, false, None)
    }

    pub fn categories(&self) -> Result<Vec<String>> {
        let mut statement = self.conn.prepare(&format!(
            "SELECT label FROM library_categories
             UNION SELECT {CATEGORY_LABEL} COLLATE NOCASE AS label FROM songs
             ORDER BY label COLLATE NOCASE"
        ))?;
        let rows = statement.query_map([], |row| row.get(0))?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }

    pub fn category_counts(&self) -> Result<Vec<CategoryCount>> {
        let mut statement = self.conn.prepare(&format!(
            "SELECT label, sum(songs), sum(favorites), sum(backing) FROM (
                SELECT label, 0 AS songs, 0 AS favorites, 0 AS backing FROM library_categories
                UNION ALL
                SELECT {CATEGORY_LABEL}, 1,
                       COALESCE(json_extract(content_json, '$.Favorite') = 1, 0),
                       CASE WHEN audio_sha256 IS NOT NULL AND backing_json IS NOT NULL THEN 1 ELSE 0 END
                FROM songs
             ) GROUP BY label COLLATE NOCASE ORDER BY label COLLATE NOCASE"
        ))?;
        let rows = statement.query_map([], |row| Ok(CategoryCount {
            label: row.get(0)?, songs: row.get(1)?, favorites: row.get(2)?, backing: row.get(3)?,
        }))?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }

    pub fn create_category(&mut self, label: &str) -> Result<()> {
        self.ensure_writable()?;
        let label = label.trim();
        if label.is_empty() || label.chars().any(char::is_control) {
            return Err("请输入单行分类名称。".into());
        }
        if PROTECTED_CATEGORIES.iter().any(|entry| entry.eq_ignore_ascii_case(label)) {
            return Err("该分类名称已保留。".into());
        }
        let tx = self.conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let inserted = tx.execute(
            "INSERT INTO library_categories(label)
             SELECT ?1 WHERE NOT EXISTS(SELECT 1 FROM songs WHERE trim(category) = ?1 COLLATE NOCASE)
             ON CONFLICT(label) DO NOTHING", [label],
        )?;
        if inserted == 0 { return Err("该分类名称已存在。".into()); }
        tx.commit()?;
        Ok(())
    }

    pub fn change_category(
        &mut self,
        source: &str,
        rename_to: Option<&str>,
        current_id: Option<&str>,
    ) -> Result<CategoryChange> {
        self.ensure_writable()?;
        let protected = |name: &str| {
            PROTECTED_CATEGORIES
                .iter()
                .any(|entry| entry.eq_ignore_ascii_case(name))
        };
        let source = source.trim();
        if source.is_empty() || protected(source) {
            return Err("默认分类不可重命名或删除。".into());
        }
        let destination = rename_to.map(str::trim).unwrap_or("弹唱");
        if destination.is_empty() || destination.chars().any(char::is_control) {
            return Err("请输入单行分类名称。".into());
        }
        if rename_to.is_some() && protected(destination) {
            return Err("该分类名称已保留。".into());
        }
        let tx = self
            .conn
            .transaction_with_behavior(TransactionBehavior::Immediate)?;
        if rename_to.is_some() && !destination.eq_ignore_ascii_case(source) {
            let exists: bool = tx.query_row(
                "SELECT EXISTS(SELECT 1 FROM songs WHERE trim(category) = ?1 COLLATE NOCASE
                              UNION ALL SELECT 1 FROM library_categories WHERE label = ?1)",
                [destination],
                |row| row.get(0),
            )?;
            if exists {
                return Err("该分类名称已存在。".into());
            }
        }
        let affected = {
            let mut query = tx.prepare(
                "SELECT id, revision FROM songs WHERE trim(category) = ?1 COLLATE NOCASE",
            )?;
            query
                .query_map([source], |row| {
                    Ok((row.get::<_, String>(0)?, row.get::<_, i64>(1)?))
                })?
                .collect::<rusqlite::Result<Vec<_>>>()?
        };
        let removed = tx.execute("DELETE FROM library_categories WHERE label = ?1", [source])?;
        if affected.is_empty() && removed == 0 {
            return Err("该分类已不存在，请刷新曲库。".into());
        }
        if rename_to.is_some() {
            tx.execute("INSERT INTO library_categories(label) VALUES (?1)", [destination])?;
        }
        let mut current = None;
        for (id, revision) in &affected {
            let state = Self::edit_in_transaction(&tx, id, *revision, |score| {
                score.set_category(destination)
            })?;
            if current_id == Some(id.as_str()) {
                current = Some(state);
            }
        }
        tx.commit()?;
        Ok(CategoryChange {
            affected: affected.len(),
            current,
        })
    }

    pub fn search_filtered(
        &self,
        query: &str,
        favorites_only: bool,
        category: Option<&str>,
    ) -> Result<Vec<Summary>> {
        self.search_with_options(query, favorites_only, false, category, LibrarySort::Recent)
    }

    pub fn search_with_options(
        &self,
        query: &str,
        favorites_only: bool,
        backing_only: bool,
        category: Option<&str>,
        sort: LibrarySort,
    ) -> Result<Vec<Summary>> {
        let (predicate, parameter, order_by) = search_filter_sql(query, sort);
        let mut statement = self.conn.prepare(&format!(
            "SELECT id, title, artist, {CATEGORY_LABEL},
                    COALESCE(json_extract(content_json, '$.Favorite') = 1, 0) AS favorite,
                    COALESCE(NULLIF(json_extract(content_json, '$.SelectedKey'), ''), json_extract(content_json, '$.OriginalKey'), ''),
                    COALESCE(CAST(json_extract(content_json, '$.Capo') AS TEXT), ''),
                    (audio_sha256 IS NOT NULL AND backing_json IS NOT NULL) AS has_backing,
                    CASE WHEN backing_json IS NOT NULL THEN
                        (SELECT size FROM media_assets WHERE sha256 = songs.audio_sha256) END,
                    CASE WHEN json_type(content_json, '$.UpdatedAt') = 'text'
                        THEN json_extract(content_json, '$.UpdatedAt') END
             FROM songs WHERE {predicate} AND (?2 = 0 OR favorite = 1)
                 AND (?3 IS NULL OR {CATEGORY_LABEL} = ?3 COLLATE NOCASE)
                 AND (?4 = 0 OR (audio_sha256 IS NOT NULL AND backing_json IS NOT NULL))
             ORDER BY {order_by} LIMIT 200"
        ))?;
        let rows = statement.query_map(params![parameter, favorites_only, category, backing_only], |row| {
            Ok(Summary {
                id: row.get(0)?,
                title: row.get(1)?,
                artist: row.get(2)?,
                category: row.get(3)?,
                favorite: row.get(4)?,
                key: row.get(5)?,
                capo: row.get(6)?,
                has_backing: row.get(7)?,
                backing_bytes: row.get(8)?,
                legacy_updated_at: row.get(9)?,
            })
        })?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }

    pub fn song_navigation(
        &self,
        current_id: Option<&str>,
        query: &str,
        favorites_only: bool,
        backing_only: bool,
        category: Option<&str>,
        sort: LibrarySort,
    ) -> Result<SongNavigation> {
        let (predicate, parameter, order_by) = search_filter_sql(query, sort);
        if let Some(target_id) = current_id.map(str::trim).filter(|id| !id.is_empty()) {
            let hit = self
                .conn
                .query_row(
                    &format!(
                        "WITH filtered AS (
                             SELECT id, title, row_id,
                                    (audio_sha256 IS NOT NULL AND backing_json IS NOT NULL) AS has_backing
                             FROM songs
                             WHERE {predicate}
                                 AND (?2 = 0 OR COALESCE(json_extract(content_json, '$.Favorite') = 1, 0))
                                 AND (?3 IS NULL OR {CATEGORY_LABEL} = ?3 COLLATE NOCASE)
                                 AND (?4 = 0 OR (audio_sha256 IS NOT NULL AND backing_json IS NOT NULL))
                         ),
                         numbered AS (
                             SELECT id,
                                    ROW_NUMBER() OVER (ORDER BY {order_by}) AS pos,
                                    COUNT(*) OVER () AS total,
                                    LAG(id) OVER (ORDER BY {order_by}) AS prev_id,
                                    LAG(title) OVER (ORDER BY {order_by}) AS prev_title,
                                    LEAD(id) OVER (ORDER BY {order_by}) AS next_id,
                                    LEAD(title) OVER (ORDER BY {order_by}) AS next_title
                             FROM filtered
                         )
                         SELECT total, pos, prev_id, prev_title, next_id, next_title
                         FROM numbered WHERE id = ?5"
                    ),
                    params![parameter, favorites_only, category, backing_only, target_id],
                    |row| {
                        let total: i64 = row.get(0)?;
                        let pos: i64 = row.get(1)?;
                        Ok(SongNavigation {
                            total: usize::try_from(total).unwrap_or(0),
                            position: usize::try_from(pos).ok(),
                            prev_id: row.get(2)?,
                            prev_title: row.get(3)?,
                            next_id: row.get(4)?,
                            next_title: row.get(5)?,
                        })
                    },
                )
                .optional()?;
            if let Some(found) = hit {
                return Ok(found);
            }
        }
        let total: i64 = self.conn.query_row(
            &format!(
                "SELECT COUNT(*) FROM songs
                 WHERE {predicate}
                     AND (?2 = 0 OR COALESCE(json_extract(content_json, '$.Favorite') = 1, 0))
                     AND (?3 IS NULL OR {CATEGORY_LABEL} = ?3 COLLATE NOCASE)
                     AND (?4 = 0 OR (audio_sha256 IS NOT NULL AND backing_json IS NOT NULL))"
            ),
            params![parameter, favorites_only, category, backing_only],
            |row| row.get(0),
        )?;
        Ok(SongNavigation {
            total: usize::try_from(total).unwrap_or(0),
            position: None,
            prev_id: None,
            prev_title: None,
            next_id: None,
            next_title: None,
        })
    }
}

fn search_filter_sql(query: &str, sort: LibrarySort) -> (&'static str, String, &'static str) {
    let query = query.trim();
    let (predicate, parameter) = if query.chars().count() >= 3 && !query.contains('\0') {
        (
            "row_id IN (SELECT rowid FROM songs_fts WHERE songs_fts MATCH ?1)",
            format!("\"{}\"", query.replace('"', "\"\"")),
        )
    } else {
        ("instr(lower(search_text), lower(?1)) > 0", query.into())
    };
    let order_by = match sort {
        LibrarySort::Recent => "row_id DESC",
        LibrarySort::TitleAsc => "title COLLATE NOCASE ASC, row_id DESC",
        LibrarySort::BackingFirst => "has_backing DESC, row_id DESC",
    };
    (predicate, parameter, order_by)
}

fn insert_song(
    tx: &Transaction<'_>,
    id: &str,
    score: &Score,
    hash: Option<&str>,
    backing: Option<&str>,
    legacy_id: Option<&str>,
) -> Result<bool> {
    let rows = tx.execute(
        "INSERT INTO songs(id, title, artist, category, search_text, content_json, audio_sha256, backing_json, legacy_id)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9) ON CONFLICT(legacy_id) DO NOTHING",
        params![id, score.title, score.artist(), score.category(), search_text(score), serde_json::to_string(score)?, hash, backing, legacy_id],
    )?;
    Ok(rows != 0)
}

pub(crate) fn hex_digest(bytes: &[u8]) -> String {
    Sha256::digest(bytes)
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect()
}

pub(crate) fn table_exists(conn: &Connection, table: &str) -> Result<bool> {
    Ok(conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = ?1)",
        [table],
        |row| row.get(0),
    )?)
}

pub(crate) fn verify_file_sha256(path: &Path, expected_size: u64, expected_hash: &str) -> Result<bool> {
    let mut reader = fs::File::open(path)?.take(expected_size.saturating_add(1));
    let mut hasher = Sha256::new();
    let mut total = 0_u64;
    let mut buffer = [0_u8; 64 * 1024];
    loop {
        let count = reader.read(&mut buffer)?;
        if count == 0 {
            break;
        }
        total += count as u64;
        if total > expected_size {
            return Ok(false);
        }
        hasher.update(&buffer[..count]);
    }
    if total != expected_size {
        return Ok(false);
    }
    let digest: String = hasher.finalize().iter().map(|byte| format!("{byte:02x}")).collect();
    Ok(digest == expected_hash)
}

#[derive(Default)]
pub(crate) struct CreatedAssets(Vec<PathBuf>);

impl CreatedAssets {
    fn record(&mut self, path: PathBuf) {
        self.0.push(path);
    }

    pub(crate) fn commit(&mut self) {
        self.0.clear();
    }
}

impl Drop for CreatedAssets {
    fn drop(&mut self) {
        for path in self.0.drain(..) {
            let _ = fs::remove_file(path);
        }
    }
}

fn store_audio(
    tx: &Transaction<'_>,
    assets: &Path,
    bytes: &[u8],
    created: &mut CreatedAssets,
) -> Result<String> {
    if bytes.len() > MAX_DECK_AUDIO_BYTES {
        return Err("伴奏文件不能超过 64 MiB。".into());
    }
    let standard_container = bytes.starts_with(b"fLaC")
        || bytes.starts_with(b"OggS")
        || bytes.starts_with(b"ID3")
        || bytes.get(4..8) == Some(b"ftyp")
        || (bytes.starts_with(b"RIFF") && bytes.get(8..12) == Some(b"WAVE"))
        || bytes.starts_with(&[0x30, 0x26, 0xB2, 0x75, 0x8E, 0x66, 0xCF, 0x11]);
    let mpeg_sync = matches!(bytes, [0xff, marker, ..] if marker & 0xe0 == 0xe0);
    if bytes.len() < 12 || !(standard_container || mpeg_sync) {
        return Err("伴奏文件头与受支持的音频格式不符。".into());
    }
    store_asset_bytes(tx, assets, bytes, created)
}

fn store_asset_bytes(
    tx: &Transaction<'_>,
    assets: &Path,
    bytes: &[u8],
    created: &mut CreatedAssets,
) -> Result<String> {
    let hash = hex_digest(bytes);
    let path = assets.join(&hash);
    match fs::symlink_metadata(&path) {
        Ok(metadata) => {
            // A hash in the filename is not proof that a previously saved resource is still valid.
            // Compare against the new bytes with a small buffer; do not rewrite an existing asset.
            let damaged = || format!("本地已有同名摘要的音频资源，但内容已损坏（{hash}）。请用完整曲库备份恢复。");
            if !metadata.is_file() || metadata.len() != bytes.len() as u64 {
                return Err(damaged().into());
            }
            let mut file = fs::File::open(&path)?;
            let mut buffer = [0u8; 64 * 1024];
            for chunk in bytes.chunks(buffer.len()) {
                let buffer = &mut buffer[..chunk.len()];
                if file.read_exact(buffer).is_err() || buffer != chunk {
                    return Err(damaged().into());
                }
            }
            if file.read(&mut buffer[..1])? != 0 {
                return Err(damaged().into());
            }
        }
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
            let mut staged = NamedTempFile::new_in(assets)?;
            staged.write_all(bytes)?;
            staged.as_file().sync_all()?;
            staged.persist_noclobber(&path)?;
            created.record(path);
        }
        Err(error) => return Err(error.into()),
    }
    tx.execute(
        "INSERT INTO media_assets VALUES (?1, ?2) ON CONFLICT(sha256) DO NOTHING",
        params![hash, bytes.len() as i64],
    )?;
    Ok(hash)
}

fn search_text(score: &Score) -> String {
    let mut parts = vec![score.title.as_str(), score.artist(), score.category()];
    for line in &score.lines {
        parts.push(&line.text);
        parts.extend(line.alt_lyrics.iter().map(String::as_str));
        parts.extend(line.chords.iter().map(|chord| chord.name.as_str()));
    }
    parts.join("\n")
}

#[cfg(test)]
mod score_meta_tests {
    use super::*;

    #[test]
    fn score_meta_reads_title_revision_and_favorite_without_opening_audio() {
        let dir = tempfile::tempdir().expect("tempdir");
        let mut library = Library::open(dir.path()).expect("open library");
        let mut score = Score::new_lyric_score();
        score.title = "海边灯塔".into();
        let entry = library
            .import(PracticePack {
                score,
                audio: None,
                backing: None,
            })
            .expect("import score");

        let meta = library.score_meta(&entry.id).expect("read score_meta");
        assert_eq!(meta.id, entry.id);
        assert_eq!(meta.revision, entry.revision);
        assert_eq!(meta.title, "海边灯塔");
        assert!(!meta.favorite);

        let updated = library
            .edit(&entry.id, entry.revision, |s| {
                s.set_favorite(true);
                Ok(())
            })
            .expect("toggle favorite");
        let meta_after = library.score_meta(&entry.id).expect("read updated score_meta");
        assert_eq!(meta_after.revision, updated.revision);
        assert!(meta_after.favorite);
    }
}
