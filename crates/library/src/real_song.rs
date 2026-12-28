use crate::{CreatedAssets, Library, Result, hex_digest, store_asset_bytes};
use rusqlite::{Connection, OptionalExtension, TransactionBehavior, params};
use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use std::fs;
use std::io::Read;
use std::path::{Path, PathBuf};

pub(crate) const DECK_SCHEMA: &str = "
CREATE TABLE IF NOT EXISTS real_song_tracks (
    sha256 TEXT PRIMARY KEY NOT NULL REFERENCES media_assets(sha256),
    name TEXT NOT NULL,
    mime TEXT NOT NULL,
    added INTEGER NOT NULL,
    settings_json TEXT NOT NULL
);";
pub const MAX_DECK_AUDIO_BYTES: usize = 64 * 1024 * 1024;

#[derive(Clone, Debug, Default, Deserialize, Serialize)]
#[serde(default, rename_all = "camelCase")]
pub struct RealSongSettings {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub a: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub b: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub speed: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub root: Option<u8>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub minor: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub analysis: Option<DeckAnalysis>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub legacy_reference: Option<String>,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DeckAnalysis {
    candidates: Vec<DeckCandidate>,
    chroma: Vec<f64>,
    analyzed_seconds: f64,
    ambiguous_relative: bool,
}
#[derive(Clone, Debug, Deserialize, Serialize)]
struct DeckCandidate { root: u8, minor: bool, label: String, score: f64, confidence: u8 }

#[derive(Clone, Debug, Serialize)]
pub struct RealSongTrack {
    pub id: String,
    pub name: String,
    pub mime: String,
    pub added: i64,
    pub bytes: i64,
    #[serde(flatten)]
    pub settings: RealSongSettings,
}

fn valid_key(id: &str) -> bool {
    id.len() == 64 && id.bytes().all(|ch| ch.is_ascii_digit() || (b'a'..=b'f').contains(&ch))
}

fn check_settings(settings: &RealSongSettings) -> Result<()> {
    let bad_time = |time: f64| !time.is_finite() || !(0.0..=86_400.0).contains(&time);
    if settings.a.is_some_and(bad_time) || settings.b.is_some_and(bad_time)
        || settings.b.is_some_and(|b| settings.a.is_none_or(|a| b <= a))
        || settings.speed.is_some_and(|speed| !(0.5..=1.5).contains(&speed))
        || settings.root.is_some_and(|pc| pc >= 12)
        || settings.legacy_reference.as_ref().is_some_and(|label| label.len() > 128 || label.chars().any(char::is_control))
        || settings.analysis.as_ref().is_some_and(|result| {
            result.candidates.len() > 12 || result.chroma.len() > 12
                || !result.analyzed_seconds.is_finite() || !(0.0..=86_400.0).contains(&result.analyzed_seconds)
                || result.chroma.iter().any(|value| !value.is_finite())
                || result.candidates.iter().any(|candidate| candidate.root >= 12 || candidate.label.len() > 64
                    || !candidate.score.is_finite() || candidate.confidence > 100)
        })
    {
        return Err("真歌的循环或定调设置无效。".into());
    }
    Ok(())
}

pub(super) fn list_tracks(conn: &Connection) -> Result<Vec<RealSongTrack>> {
    if !crate::table_exists(conn, "real_song_tracks")? {
        return Ok(Vec::new());
    }
    let mut statement = conn.prepare(
        "SELECT t.sha256, t.name, t.mime, t.added, a.size, t.settings_json
         FROM real_song_tracks t LEFT JOIN media_assets a ON a.sha256 = t.sha256 ORDER BY t.added DESC, t.sha256",
    )?;
    let mut rows = statement.query([])?;
    let mut out = Vec::new();
    while let Some(row) = rows.next()? {
        let id: String = row.get(0)?;
        let name: String = row.get(1)?;
        let mime: String = row.get(2)?;
        let added: i64 = row.get(3)?;
        let bytes: i64 = row.get(4)?;
        let json: String = row.get(5)?;
        if !valid_key(&id) || name.trim().is_empty() || name.len() > 1024 || name.chars().any(char::is_control)
            || !(mime.is_empty() || mime.starts_with("audio/")) || mime.len() > 128
            || !(1..=MAX_DECK_AUDIO_BYTES as i64).contains(&bytes) || json.len() > 65_536
        {
            return Err("真歌资源索引不完整。".into());
        }
        let settings = serde_json::from_str(&json)?;
        check_settings(&settings)?;
        out.push(RealSongTrack { id, name, mime, added, bytes, settings });
        if out.len() > 4_000 { return Err("真歌曲库超过 4,000 首。".into()); }
    }
    Ok(out)
}

pub(super) fn insert_track(conn: &Connection, track: &RealSongTrack, replace: bool) -> Result<bool> {
    let mode = if replace {
        "ON CONFLICT(sha256) DO UPDATE SET name = excluded.name, mime = excluded.mime,
         added = excluded.added, settings_json = excluded.settings_json"
    } else { "ON CONFLICT(sha256) DO NOTHING" };
    let changed = conn.execute(
        &format!("INSERT INTO real_song_tracks (sha256, name, mime, added, settings_json)
                  VALUES (?1, ?2, ?3, ?4, ?5) {mode}"),
        params![track.id, track.name, track.mime, track.added, serde_json::to_string(&track.settings)?],
    )?;
    Ok(changed != 0)
}

impl Library {
    pub fn real_song_tracks(&self) -> Result<Vec<RealSongTrack>> { list_tracks(&self.conn) }

    pub fn add_real_song_track(
        &mut self, filename: &str, mime: &str, added: i64, settings: RealSongSettings, audio: &[u8],
    ) -> Result<(String, bool)> {
        self.ensure_writable()?;
        if audio.is_empty() || audio.len() > MAX_DECK_AUDIO_BYTES { return Err("请选择 64 MiB 以内的非空音频。".into()); }
        let name = filename.rsplit(['/', '\\']).next().unwrap_or_default().trim();
        if name.is_empty() || name.len() > 1024 || name.chars().any(char::is_control) {
            return Err("真歌文件名无效。".into());
        }
        let mime = if mime.starts_with("audio/") && mime.len() <= 128 && !mime.chars().any(char::is_control) { mime } else { "" };
        check_settings(&settings)?;
        let tx = self.conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let mut created = CreatedAssets::default();
        let id = hex_digest(audio);
        let already_exists: bool = tx.query_row("SELECT EXISTS(SELECT 1 FROM real_song_tracks WHERE sha256 = ?1)", [&id], |row| row.get(0))?;
        let existing: i64 = tx.query_row("SELECT COUNT(*) FROM real_song_tracks", [], |row| row.get(0))?;
        if !already_exists && existing >= 4_000 { return Err("真歌曲库超过 4,000 首。".into()); }
        store_asset_bytes(&tx, &self.assets, audio, &mut created)?;
        let track = RealSongTrack { id: id.clone(), name: name.into(), mime: mime.into(), added, bytes: audio.len() as i64, settings };
        let added = insert_track(&tx, &track, false)?;
        tx.commit()?;
        created.commit();
        Ok((id, added))
    }

    pub fn store_real_song_settings(&mut self, id: &str, settings: RealSongSettings) -> Result<()> {
        self.ensure_writable()?;
        check_settings(&settings)?;
        let changed = self.conn.execute(
            "UPDATE real_song_tracks SET settings_json = ?2 WHERE sha256 = ?1",
            params![id, serde_json::to_string(&settings)?],
        )?;
        if changed != 1 { return Err("这首歌已经不在真歌库。".into()); }
        Ok(())
    }

    pub fn remove_real_song_track(&mut self, id: &str) -> Result<()> {
        self.ensure_writable()?;
        self.conn.execute("DELETE FROM real_song_tracks WHERE sha256 = ?1", [id])?;
        Ok(())
    }

    /// Resolve the on-disk asset path and expected byte length under the library lock
    /// so callers can perform disk I/O and SHA-256 verification outside `Mutex<Library>`.
    pub fn real_song_audio_ref(&self, id: &str) -> Result<(PathBuf, i64)> {
        if !valid_key(id) { return Err("真歌资源编号无效。".into()); }
        let size: i64 = self.conn.query_row(
            "SELECT a.size FROM real_song_tracks t JOIN media_assets a ON a.sha256 = t.sha256 WHERE t.sha256 = ?1",
            [id], |row| row.get(0),
        ).optional()?.ok_or("真歌已移除。")?;
        Ok((self.assets.join(id), size))
    }

    pub fn real_song_audio(&self, id: &str) -> Result<Vec<u8>> {
        let (path, size) = self.real_song_audio_ref(id)?;
        read_verified_real_song_audio(&path, id, size)
    }

    fn verify_deck_audio_file(&self, id: &str, size: i64) -> Result<()> {
        let path = self.assets.join(id);
        let info = fs::symlink_metadata(&path).map_err(|_| "本机真歌音频文件缺失。")?;
        if !info.is_file() || size < 1 || info.len() != size as u64 || info.len() > MAX_DECK_AUDIO_BYTES as u64 {
            return Err("本机真歌音频大小与曲库索引不一致。".into());
        }
        if !crate::verify_file_sha256(&path, size as u64, id)? {
            return Err("本机真歌音频校验失败。".into());
        }
        Ok(())
    }

    // Merge on the staged backup before replacing the SQLite library. Files referenced
    // only by local tracks are already in the current asset directory.
    pub(super) fn merge_local_real_songs(&self, staged: &mut Connection, backup_assets: &HashSet<String>) -> Result<usize> {
        let local = self.real_song_tracks()?;
        let tx = staged.transaction()?;
        for track in local {
            if !backup_assets.contains(&track.id) {
                self.verify_deck_audio_file(&track.id, track.bytes)?;
                tx.execute(
                    "INSERT INTO media_assets VALUES (?1, ?2) ON CONFLICT(sha256) DO NOTHING",
                    params![track.id, track.bytes],
                )?;
            }
            insert_track(&tx, &track, true)?;
        }
        let count = list_tracks(&tx)?.len();
        tx.commit()?;
        Ok(count)
    }
}

/// Read and SHA-256 verify a real-song audio asset directly from disk without holding `Library`.
pub fn read_verified_real_song_audio(path: &Path, id: &str, size: i64) -> Result<Vec<u8>> {
    let info = fs::symlink_metadata(path).map_err(|_| "本机真歌音频文件缺失。")?;
    if !info.is_file() || size < 1 || info.len() != size as u64 || info.len() > MAX_DECK_AUDIO_BYTES as u64 {
        return Err("本机真歌音频大小与曲库索引不一致。".into());
    }
    let mut bytes = Vec::with_capacity(size as usize);
    std::io::Read::take(fs::File::open(path)?, size as u64 + 1).read_to_end(&mut bytes)?;
    if bytes.len() as i64 != size || hex_digest(&bytes) != id {
        return Err("本机真歌音频校验失败。".into());
    }
    Ok(bytes)
}
