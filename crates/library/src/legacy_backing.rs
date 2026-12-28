use crate::{CreatedAssets, Library, MAX_DECK_AUDIO_BYTES, RealSongSettings, RealSongTrack, Result, hex_digest,
    legacy::readonly_legacy_snapshot, real_song::insert_track, store_asset_bytes, store_audio};
use rusqlite::{OptionalExtension, TransactionBehavior, params};
use serde::Serialize;
use std::{fs, io::Read, path::Path};
use stringnote_score::{BackingMetadata, decode_json};

#[derive(Default, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LegacyBackingImport {
    pub bound_ids: Vec<String>,
    pub already_bound: usize,
    pub unmatched: usize,
    pub unavailable: usize,
    pub independent_added: usize,
    pub independent_existing: usize,
}

fn read_audio(root: &Path, relative_path: &str, hash: &str, expected_size: i64) -> Result<Vec<u8>> {
    if hash.len() != 64 || !hash.bytes().all(|ch| ch.is_ascii_hexdigit())
        || !(1..=MAX_DECK_AUDIO_BYTES as i64).contains(&expected_size)
    {
        return Err("旧伴奏的摘要或文件大小无效。".into());
    }
    let normalized = relative_path.replace('\\', "/");
    let filename = normalized.strip_prefix("assets/audio/").ok_or("不是旧版托管音频路径。")?;
    let (stem, extension) = filename.split_once('.').ok_or("旧版音频文件名无效。")?;
    if !stem.eq_ignore_ascii_case(&hash[..24]) || extension.is_empty() || extension.len() > 10
        || !extension.bytes().all(|ch| ch.is_ascii_alphanumeric())
    {
        return Err("旧版音频文件名和摘要不匹配。".into());
    }
    let path = root.join(filename);
    let absolute = path.canonicalize()?;
    if absolute.parent() != Some(root) || !fs::symlink_metadata(&path)?.is_file() {
        return Err("旧版音频不在指定目录中。".into());
    }
    let file = fs::File::open(absolute)?;
    if file.metadata()?.len() != expected_size as u64 {
        return Err("旧版音频大小与数据库不一致。".into());
    }
    let mut bytes = Vec::new();
    file.take(expected_size as u64 + 1).read_to_end(&mut bytes)?;
    if bytes.len() as i64 != expected_size || !hex_digest(&bytes).eq_ignore_ascii_case(hash) {
        return Err("旧版音频内容未通过校验。".into());
    }
    Ok(bytes)
}

fn legacy_key(key: &str) -> Option<(u8, bool)> {
    let key = key.trim().strip_prefix("1=").unwrap_or(key.trim()).trim();
    let mut chars = key.chars().peekable();
    let natural = match chars.next()?.to_ascii_uppercase() {
        'C' => 0i8, 'D' => 2, 'E' => 4, 'F' => 5, 'G' => 7, 'A' => 9, 'B' => 11,
        _ => return None,
    };
    let accidental = match chars.peek().copied() {
        Some('#' | '♯') => { chars.next(); 1 },
        Some('b' | '♭') => { chars.next(); -1 },
        _ => 0,
    };
    let suffix: String = chars.collect();
    let suffix = suffix.trim().to_ascii_lowercase();
    let minor = match suffix.as_str() {
        "m" | "min" | "minor" | "小调" => true,
        "" | "maj" | "major" | "大调" | "调" => false,
        _ => return None,
    };
    Some(((natural + accidental).rem_euclid(12) as u8, minor))
}

fn clean_label(text: &str, limit: usize) -> String {
    text.trim().chars().filter(|ch| !ch.is_control()).take(limit).collect()
}

fn deck_mime(path: &str) -> &'static str {
    match path.rsplit('.').next().unwrap_or("").to_ascii_lowercase().as_str() {
        "mp3" => "audio/mpeg", "wav" => "audio/wav", "flac" => "audio/flac",
        "m4a" | "mp4" => "audio/mp4", "aac" => "audio/aac", "ogg" | "opus" => "audio/ogg",
        "webm" => "audio/webm", _ => "",
    }
}

pub fn probe_legacy_backing_durations(
    snapshot: &[u8],
    source_directory: &Path,
    duration_for: &impl Fn(&[u8]) -> Option<f64>,
) -> std::collections::HashMap<String, f64> {
    let mut map = std::collections::HashMap::new();
    let Ok(source_root) = source_directory.canonicalize() else { return map };
    let Ok(root) = source_root.join("assets").join("audio").canonicalize() else { return map };
    if !root.is_dir() || !root.starts_with(&source_root) || root == source_root {
        return map;
    }
    let Ok((_file, legacy)) = readonly_legacy_snapshot(snapshot, None) else { return map };
    let tables: i64 = legacy
        .query_row(
            "SELECT count(*) FROM sqlite_schema WHERE type = 'table' AND name IN ('media_assets','audio_deck_tracks')",
            [],
            |row| row.get(0),
        )
        .unwrap_or(0);
    if tables != 2 {
        return map;
    }
    let Ok(mut stmt) = legacy.prepare(
        "SELECT DISTINCT a.relative_path, a.sha256, a.size_bytes
         FROM audio_deck_tracks t JOIN media_assets a ON a.id = t.asset_id",
    ) else {
        return map;
    };
    let Ok(mut rows) = stmt.query([]) else { return map };
    while let Ok(Some(row)) = rows.next() {
        let (Ok(Some(relative)), Ok(Some(digest)), Ok(Some(size))) = (
            row.get::<_, Option<String>>(0),
            row.get::<_, Option<String>>(1),
            row.get::<_, Option<i64>>(2),
        ) else {
            continue;
        };
        let key = digest.to_ascii_lowercase();
        if map.contains_key(&key) {
            continue;
        }
        if let Ok(bytes) = read_audio(&root, &relative, &digest, size)
            && let Some(duration) = duration_for(&bytes).filter(|t| t.is_finite() && *t > 0.0)
        {
            map.insert(key, duration);
        }
    }
    map
}

pub fn lookup_probed_duration(
    durations: &std::collections::HashMap<String, f64>,
    bytes: &[u8],
) -> Option<f64> {
    durations.get(&crate::hex_digest(bytes)).copied()
}

impl Library {
    /// Add bindings only to exact WPF song IDs and merge independent deck tracks by content.
    pub fn import_legacy_backing(
        &mut self,
        snapshot: &[u8],
        source_directory: &Path,
        duration_for: impl Fn(&[u8]) -> Option<f64>,
    ) -> Result<LegacyBackingImport> {
        self.import_legacy_backing_scoped(snapshot, source_directory, None, duration_for)
    }

    /// Optionally limit the operation to one current song's exact legacy ID.
    pub fn import_legacy_backing_scoped(
        &mut self,
        snapshot: &[u8],
        source_directory: &Path,
        song_id: Option<&str>,
        duration_for: impl Fn(&[u8]) -> Option<f64>,
    ) -> Result<LegacyBackingImport> {
        self.ensure_writable()?;
        let source_root = source_directory.canonicalize()?;
        let root = source_root.join("assets").join("audio").canonicalize()
            .map_err(|_| "请选择旧版曲库根目录（里面应有 assets/audio）。")?;
        if !root.is_dir() || !root.starts_with(&source_root) || root == source_root {
            return Err("旧版音频目录不在所选曲库内。".into());
        }
        let (_file, legacy) = readonly_legacy_snapshot(snapshot, Some(&self.directory))?;
        let tables: i64 = legacy.query_row(
            "SELECT count(*) FROM sqlite_schema WHERE type = 'table' AND name IN ('media_assets','audio_deck_tracks')",
            [], |row| row.get(0),
        )?;
        let mut result = LegacyBackingImport::default();
        if tables != 2 {
            return Err("这份备份没有旧版伴奏索引，请选择含音频记录的 .db 备份。".into());
        }
        let mut columns = legacy.prepare("PRAGMA table_info(audio_deck_tracks)")?;
        let names = columns.query_map([], |row| row.get::<_, String>(1))?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        let bpm = if names.iter().any(|name| name == "base_bpm") { "t.base_bpm" } else { "0" };
        let offset = if names.iter().any(|name| name == "sync_offset_sec") { "t.sync_offset_sec" } else { "0.0" };
        let sql = format!("SELECT t.song_id, t.loop_a_sec, t.loop_b_sec, t.speed_ratio, t.detected_key,
            t.user_key, t.is_minor, {offset}, {bpm}, a.original_name, a.relative_path, a.sha256, a.size_bytes, t.title
            FROM audio_deck_tracks t LEFT JOIN media_assets a ON a.id = t.asset_id
            WHERE (?1 IS NULL OR t.song_id = ?1)
            ORDER BY t.last_played_at DESC, t.id");
        let tx = self.conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let mut created = CreatedAssets::default();
        let legacy_target = if let Some(song_id) = song_id {
            let (legacy_id, bound): (Option<String>, bool) = tx.query_row(
                "SELECT legacy_id, (audio_sha256 IS NOT NULL OR backing_json IS NOT NULL)
                 FROM songs WHERE id = ?1",
                [song_id], |row| Ok((row.get(0)?, row.get(1)?)),
            ).optional()?.ok_or("当前曲谱已不存在，请重新选择。")?;
            if bound {
                result.already_bound = 1;
                return Ok(result);
            }
            Some(legacy_id.filter(|id| !id.trim().is_empty())
                .ok_or("这首曲谱没有旧版 ID，无法安全确定是哪一条伴奏。")?)
        } else {
            None
        };
        let mut source = legacy.prepare(&sql)?;
        let mut rows = source.query([legacy_target.as_deref()])?;
        let mut deck_count: i64 = tx.query_row("SELECT COUNT(*) FROM real_song_tracks", [], |row| row.get(0))?;
        let added = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH)
            .map(|time| time.as_millis() as i64).unwrap_or_default();
        while let Some(row) = rows.next()? {
            let legacy_id: String = row.get(0)?;
            let target: Option<(String, String)> = if legacy_id.trim().is_empty() {
                None
            } else {
                let target: Option<(String, String, bool)> = tx.query_row(
                    "SELECT id, content_json, (audio_sha256 IS NOT NULL OR backing_json IS NOT NULL)
                     FROM songs WHERE legacy_id = ?1",
                    [&legacy_id], |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
                ).optional()?;
                match target {
                    None => { result.unmatched += 1; continue; }
                    Some((_, _, true)) => { result.already_bound += 1; continue; }
                    Some((id, json, false)) => Some((id, json)),
                }
            };
            let relative: Option<String> = row.get(10)?;
            let digest: Option<String> = row.get(11)?;
            let size: Option<i64> = row.get(12)?;
            let (Some(relative), Some(digest), Some(size)) = (relative, digest, size) else {
                result.unavailable += 1;
                continue;
            };
            if target.is_none() && digest.len() == 64 && digest.bytes().all(|ch| ch.is_ascii_hexdigit()) {
                let exists: bool = tx.query_row(
                    "SELECT EXISTS(SELECT 1 FROM real_song_tracks WHERE sha256 = ?1)",
                    [digest.to_ascii_lowercase()], |row| row.get(0),
                )?;
                if exists { result.independent_existing += 1; continue; }
                if deck_count >= 4_000 { return Err("真歌曲库已达 4,000 首。".into()); }
            }
            let Ok(bytes) = read_audio(&root, &relative, &digest, size) else {
                result.unavailable += 1;
                continue;
            };
            let Some(duration) = duration_for(&bytes).filter(|time| time.is_finite() && *time > 0.0) else {
                result.unavailable += 1;
                continue;
            };
            let filename: Option<String> = row.get(9)?;
            let filename = filename.as_deref().filter(|name| !name.trim().is_empty())
                .unwrap_or_else(|| relative.rsplit('/').next().unwrap_or(&relative));
            let a: Option<f64> = row.get(1)?;
            let b: Option<f64> = row.get(2)?;
            let range = a.zip(b).filter(|&(a, b)| a >= 0.0 && b <= duration && b - a >= 0.1);
            let speed: f64 = row.get(3)?;
            let speed = (0.5..=1.5).contains(&speed).then_some(speed);
            let detected = clean_label(&row.get::<_, String>(4)?, 32);
            let confirmed = clean_label(&row.get::<_, String>(5)?, 32);
            let Some((id, json)) = target else {
                let title = clean_label(&row.get::<_, String>(13)?, 160);
                let name = if title.is_empty() { clean_label(filename, 160) } else { title };
                let name = if name.is_empty() { "未命名真歌".into() } else { name };
                let (root, minor) = legacy_key(&confirmed).unzip();
                let range = range.filter(|&(_, b)| b <= 86_400.0);
                let hash = store_asset_bytes(&tx, &self.assets, &bytes, &mut created)?;
                let track = RealSongTrack {
                    id: hash, name, mime: deck_mime(&relative).into(), added, bytes: size,
                    settings: RealSongSettings {
                        a: range.map(|(a, _)| a), b: range.map(|(_, b)| b), speed, root, minor,
                        legacy_reference: (!detected.is_empty()).then_some(detected),
                        ..RealSongSettings::default()
                    },
                };
                if insert_track(&tx, &track, false)? {
                    result.independent_added += 1;
                    deck_count += 1;
                } else {
                    result.independent_existing += 1;
                }
                continue;
            };
            let score = decode_json(json.as_bytes())?;
            let mut backing = BackingMetadata::for_audio(&score, filename, &bytes)?;
            if let Some((a, b)) = range {
                backing.loop_a_sec = Some(a);
                backing.loop_b_sec = Some(b);
            }
            backing.speed_ratio = speed;
            backing.detected_key = detected;
            backing.user_key = confirmed;
            backing.is_minor = row.get(6)?;
            let offset: f64 = row.get(7)?;
            if (-600.0..=36_000.0).contains(&offset) { backing.sync_offset_sec = offset; }
            let bpm: i32 = row.get(8)?;
            if (24..=240).contains(&bpm) { backing.base_bpm = bpm; }
            let hash = store_audio(&tx, &self.assets, &bytes, &mut created)?;
            crate::history::forget_bpm(&tx, &id)?;
            tx.execute(
                "UPDATE songs SET audio_sha256 = ?2, backing_json = ?3, revision = revision + 1 WHERE id = ?1",
                params![id, hash, serde_json::to_string(&backing)?],
            )?;
            result.bound_ids.push(id);
        }
        if legacy_target.is_some() && result.bound_ids.is_empty() && result.unavailable == 0 {
            result.unmatched = 1;
        }
        tx.commit()?;
        created.commit();
        Ok(result)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use rusqlite::Connection;

    #[test]
    fn imports_only_unbound_exact_legacy_ids_and_keeps_source_unchanged() {
        let temp = tempfile::tempdir().unwrap();
        let audio_directory = temp.path().join("assets/audio");
        fs::create_dir_all(&audio_directory).unwrap();
        let audio = b"RIFF\x00\x00\x00\x00WAVE";
        let hash = hex_digest(audio);
        let filename = format!("{}.wav", &hash[..24]);
        fs::write(audio_directory.join(&filename), audio).unwrap();

        let path = temp.path().join("legacy.db");
        let db = Connection::open(&path).unwrap();
        db.execute_batch("
            CREATE TABLE media_assets (id, original_name, relative_path, sha256, size_bytes);
            CREATE TABLE audio_deck_tracks (id, asset_id, song_id, loop_a_sec, loop_b_sec, speed_ratio,
                detected_key, user_key, is_minor, last_played_at, sync_offset_sec, base_bpm, title);
        ").unwrap();
        db.execute("INSERT INTO media_assets VALUES ('asset','song.wav',?1,?2,?3)",
            params![format!("assets/audio/{filename}"), hash, audio.len() as i64]).unwrap();
        db.execute("INSERT INTO media_assets VALUES ('wrong','foreign.wav',?1,?2,?3)",
            params![format!("assets/audio/../{filename}"), hash, audio.len() as i64]).unwrap();
        for (asset, id) in [("asset", "old"), ("asset", "unknown"), ("wrong", "unsafe"), ("asset", "")] {
            db.execute("INSERT INTO audio_deck_tracks VALUES (?1,?2,?1,0.5,2.0,0.85,'F','Dm',1,'2026-12-13',-0.125,92,'测试真歌')",
                params![id, asset]).unwrap();
        }
        drop(db);
        let snapshot = fs::read(&path).unwrap();
        let mut scoped = Library::open(&temp.path().join("scoped")).unwrap();
        let scoped_import = scoped.import_legacy_json(br#"{"Songs":[{"Id":"old","Title":"Existing"},{"Id":"unsafe","Title":"Other"}]}"#).unwrap();
        let scoped_id = scoped_import.first_added_id.unwrap();
        let one = scoped.import_legacy_backing_scoped(&snapshot, temp.path(), Some(&scoped_id), |_| Some(10.0)).unwrap();
        assert_eq!(one.bound_ids, vec![scoped_id.clone()]);
        assert_eq!((one.unmatched, one.unavailable, one.independent_added), (0, 0, 0));
        assert!(scoped.real_song_tracks().unwrap().is_empty());
        let again = scoped.import_legacy_backing_scoped(&snapshot, temp.path(), Some(&scoped_id), |_| Some(10.0)).unwrap();
        assert_eq!(again.already_bound, 1);
        assert!(again.bound_ids.is_empty());

        let mut library = Library::open(&temp.path().join("current")).unwrap();
        let imported = library.import_legacy_json(br#"{"Songs":[{"Id":"old","Title":"Existing"},{"Id":"unsafe","Title":"Other"}]}"#).unwrap();
        let id = imported.first_added_id.unwrap();
        let before = library.load(&id).unwrap();
        let result = library.import_legacy_backing(&snapshot, temp.path(), |_| Some(10.0)).unwrap();
        assert_eq!(result.bound_ids, vec![id.clone()]);
        assert_eq!((result.already_bound, result.unmatched, result.unavailable, result.independent_added), (0, 1, 1, 1));
        let tracks = library.real_song_tracks().unwrap();
        assert_eq!(tracks.len(), 1);
        assert_eq!(tracks[0].name, "测试真歌");
        assert_eq!(tracks[0].settings.root, Some(2));
        assert_eq!(tracks[0].settings.legacy_reference.as_deref(), Some("F"));
        let mut edited = tracks[0].settings.clone();
        edited.speed = Some(0.75);
        library.store_real_song_settings(&tracks[0].id, edited).unwrap();
        let current = library.load(&id).unwrap();
        assert_eq!(current.revision, before.revision + 1);
        assert_eq!(current.pack.score.title, before.pack.score.title);
        assert_eq!(current.pack.audio.as_deref(), Some(audio.as_slice()));
        let backing = current.pack.backing.unwrap();
        assert_eq!((backing.loop_a_sec, backing.loop_b_sec), (Some(0.5), Some(2.0)));
        assert_eq!((backing.speed_ratio, backing.base_bpm, backing.sync_offset_sec), (Some(0.85), 92, -0.125));
        assert_eq!((backing.user_key.as_str(), backing.is_minor), ("Dm", true));
        let again = library.import_legacy_backing(&snapshot, temp.path(), |_| Some(10.0)).unwrap();
        assert!(again.bound_ids.is_empty());
        assert_eq!(again.already_bound, 1);
        assert_eq!(again.independent_existing, 1);
        assert_eq!(library.real_song_tracks().unwrap()[0].settings.speed, Some(0.75));
        assert_eq!(legacy_key("1= B♭ 小调"), Some((10, true)));
        assert_eq!(legacy_key("G 大调"), Some((7, false)));
        assert_eq!(legacy_key("Cmaj7"), None);
        assert_eq!(library.search("").unwrap().len(), 2);
        assert_eq!(fs::read(&path).unwrap(), snapshot);
        assert_eq!(fs::read(audio_directory.join(filename)).unwrap(), audio);
    }
}
