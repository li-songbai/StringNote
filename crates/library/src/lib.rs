mod backup;
mod history;
mod legacy;

pub use backup::BackupSummary;
pub use history::{HistoryAction, HistoryState, ScoreState};
pub use legacy::LegacyImport;
use rusqlite::{Connection, OptionalExtension, Transaction, TransactionBehavior, params};
use serde::Serialize;
use sha2::{Digest, Sha256};
use std::{
    error::Error,
    fs,
    io::Write,
    path::{Path, PathBuf},
};
use stringnote_score::{BackingMetadata, PracticePack, Score, decode_json};
use tempfile::NamedTempFile;
use uuid::Uuid;

type Result<T> = std::result::Result<T, Box<dyn Error + Send + Sync>>;
const CATEGORY_LABEL: &str = "COALESCE(NULLIF(trim(category), ''), '未分类')";

pub struct Library {
    directory: PathBuf,
    conn: Connection,
    assets: PathBuf,
}

#[derive(Serialize)]
pub struct Summary {
    pub id: String,
    pub title: String,
    pub artist: String,
    pub category: String,
    pub favorite: bool,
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
        let assets = directory.join("assets");
        fs::create_dir_all(&assets)?;
        let mut conn = Connection::open(directory.join("stringnote.db"))?;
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
            tx.execute_batch(SCHEMA)?;
            "1".to_owned()
        };
        match version.as_str() {
            "1" => tx.execute_batch(history::MIGRATION)?,
            "2" => {}
            _ => return Err("不支持此版本的弦笺实验曲库。".into()),
        }
        tx.commit()?;
        conn.pragma_update(None, "journal_mode", "WAL")?;
        Ok(Self {
            directory: directory.to_path_buf(),
            conn,
            assets,
        })
    }

    pub fn import(&mut self, mut pack: PracticePack) -> Result<Entry> {
        let id = Uuid::new_v4().simple().to_string();
        pack.score.set_id(&id);
        let tx = self
            .conn
            .transaction_with_behavior(TransactionBehavior::Immediate)?;
        let hash = pack
            .audio
            .as_deref()
            .map(|bytes| store_audio(&tx, &self.assets, bytes))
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
        Ok(Entry {
            id,
            revision: 0,
            pack,
            history: HistoryState::default(),
            audio_path: hash.map(|hash| self.assets.join(hash)),
        })
    }

    pub fn attach_backing(
        &mut self,
        id: &str,
        revision: i64,
        filename: &str,
        audio: Vec<u8>,
    ) -> Result<Entry> {
        let tx = self
            .conn
            .transaction_with_behavior(TransactionBehavior::Immediate)?;
        let (step, json) = history::current_score(&tx, id, revision)?;
        let score = decode_json(json.as_bytes())?;
        let metadata = BackingMetadata::for_audio(&score, filename, &audio)?;
        let hash = store_audio(&tx, &self.assets, &audio)?;
        tx.execute(
            "UPDATE songs SET audio_sha256 = ?2, backing_json = ?3, revision = revision + 1 WHERE id = ?1",
            params![id, hash, serde_json::to_string(&metadata)?],
        )?;
        let history = history::history_state(&tx, id, step)?;
        tx.commit()?;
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

    pub fn save_practice_settings(
        &mut self,
        id: &str,
        revision: i64,
        bpm: i32,
        offset: f64,
        range: Option<(f64, f64)>,
    ) -> Result<(i64, BackingMetadata)> {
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
        backing.base_bpm = bpm;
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

    pub fn load(&self, id: &str) -> Result<Entry> {
        let mut entry = self.load_for_playback(id)?;
        entry.pack.audio = entry.audio_path.as_ref().map(fs::read).transpose()?;
        Ok(entry)
    }

    pub fn load_for_playback(&self, id: &str) -> Result<Entry> {
        let (revision, json, hash, backing, history): (i64, String, Option<String>, Option<String>, HistoryState) =
            self.conn.query_row(
                "SELECT revision, content_json, audio_sha256, backing_json,
                    EXISTS (SELECT 1 FROM song_history WHERE song_id = songs.id AND step = songs.history_step - 1),
                    EXISTS (SELECT 1 FROM song_history WHERE song_id = songs.id AND step = songs.history_step + 1)
                 FROM songs WHERE id = ?1",
                [id], |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?,
                    HistoryState { can_undo: row.get(4)?, can_redo: row.get(5)? })),
            )?;
        let audio_path = hash
            .map(|hash| -> Result<PathBuf> {
                if hash.len() != 64 || !hash.bytes().all(|byte| byte.is_ascii_hexdigit()) {
                    return Err("伴奏文件索引无效。".into());
                }
                let path = self.assets.join(hash);
                if !path.is_file() {
                    return Err("伴奏文件缺失。".into());
                }
                Ok(path)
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

    pub fn search(&self, query: &str) -> Result<Vec<Summary>> {
        self.search_filtered(query, false, None)
    }

    pub fn categories(&self) -> Result<Vec<String>> {
        let mut statement = self.conn.prepare(&format!(
            "SELECT DISTINCT {CATEGORY_LABEL} COLLATE NOCASE AS label FROM songs
             ORDER BY label COLLATE NOCASE"
        ))?;
        let rows = statement.query_map([], |row| row.get(0))?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }

    pub fn search_filtered(
        &self,
        query: &str,
        favorites_only: bool,
        category: Option<&str>,
    ) -> Result<Vec<Summary>> {
        let query = query.trim();
        let (predicate, parameter) = if query.chars().count() >= 3 && !query.contains('\0') {
            (
                "row_id IN (SELECT rowid FROM songs_fts WHERE songs_fts MATCH ?1)",
                format!("\"{}\"", query.replace('"', "\"\"")),
            )
        } else {
            ("instr(lower(search_text), lower(?1)) > 0", query.into())
        };
        let mut statement = self.conn.prepare(&format!(
            "SELECT id, title, artist, {CATEGORY_LABEL},
                    COALESCE(json_extract(content_json, '$.Favorite') = 1, 0) AS favorite
             FROM songs WHERE {predicate} AND (?2 = 0 OR favorite = 1)
                 AND (?3 IS NULL OR {CATEGORY_LABEL} = ?3 COLLATE NOCASE)
             ORDER BY row_id DESC LIMIT 200"
        ))?;
        let rows = statement.query_map(params![parameter, favorites_only, category], |row| {
            Ok(Summary {
                id: row.get(0)?,
                title: row.get(1)?,
                artist: row.get(2)?,
                category: row.get(3)?,
                favorite: row.get(4)?,
            })
        })?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }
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

fn store_audio(tx: &Transaction<'_>, assets: &Path, bytes: &[u8]) -> Result<String> {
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
    let hash = hex_digest(bytes);
    let path = assets.join(&hash);
    if !path.is_file() {
        let mut staged = NamedTempFile::new_in(assets)?;
        staged.write_all(bytes)?;
        staged.as_file().sync_all()?;
        staged.persist_noclobber(path)?;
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
