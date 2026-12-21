use crate::{Library, Result, hex_digest};
use rusqlite::{Connection, OpenFlags, TransactionBehavior, params};
use serde::Serialize;
use std::{collections::HashSet, fs};

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MediaCleanupPreview { pub files: usize, pub bytes: u64, pub token: String }

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MediaCleanupResult { pub files: usize, pub bytes: u64, pub failed: usize }

fn referenced(conn: &Connection, hashes: &mut HashSet<String>) -> Result<()> {
    let mut queries = vec!["SELECT audio_sha256 FROM songs WHERE audio_sha256 IS NOT NULL"];
    if crate::table_exists(conn, "real_song_tracks")? {
        queries.push("SELECT sha256 FROM real_song_tracks");
    }
    for sql in queries {
        let mut query = conn.prepare(sql)?;
        for hash in query.query_map([], |row| row.get::<_, String>(0))? { hashes.insert(hash?); }
    }
    Ok(())
}

pub(super) fn remove_unreferenced_rows(conn: &Connection) -> Result<()> {
    if crate::table_exists(conn, "real_song_tracks")? {
        conn.execute(
            "DELETE FROM media_assets WHERE NOT EXISTS (SELECT 1 FROM songs WHERE audio_sha256 = media_assets.sha256)
             AND NOT EXISTS (SELECT 1 FROM real_song_tracks WHERE sha256 = media_assets.sha256)",
            [],
        )?;
    } else {
        conn.execute(
            "DELETE FROM media_assets WHERE NOT EXISTS (SELECT 1 FROM songs WHERE audio_sha256 = media_assets.sha256)",
            [],
        )?;
    }
    Ok(())
}

impl Library {
    fn cleanup_candidates(&self) -> Result<Vec<(String, u64)>> {
        let mut hashes = HashSet::new();
        referenced(&self.conn, &mut hashes)?;
        let entries = self.list_snapshots()?;
        if !entries.is_empty() {
            let snapshots = self.snapshots_dir()?;
            for entry in entries {
                let path = snapshots.join(entry.id);
                if !fs::symlink_metadata(&path)?.is_file() { return Err("历史快照路径无效，未清理任何音频。".into()); }
                let snapshot = Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_ONLY)?;
                snapshot.pragma_update(None, "trusted_schema", false)?;
                if snapshot.query_row("PRAGMA quick_check", [], |row| row.get::<_, String>(0))? != "ok" {
                    return Err("存在无法校验的历史快照，未清理任何音频。".into());
                }
                referenced(&snapshot, &mut hashes)?;
            }
        }

        let assets = self.assets.canonicalize()?;
        if assets.parent() != Some(self.directory.canonicalize()?.as_path())
            || assets.file_name().and_then(|name| name.to_str()) != Some("assets") {
            return Err("音频目录不在当前曲库内。".into());
        }
        let mut candidates = Vec::new();
        for entry in fs::read_dir(assets)? {
            let entry = entry?;
            let name = entry.file_name();
            let Some(name) = name.to_str() else { continue; };
            if name.len() == 64 && name.bytes().all(|ch| ch.is_ascii_digit() || (b'a'..=b'f').contains(&ch))
                && !hashes.contains(name) && entry.file_type()?.is_file()
            {
                candidates.push((name.to_owned(), entry.metadata()?.len()));
            }
        }
        candidates.sort_unstable();
        Ok(candidates)
    }

    pub fn preview_media_cleanup(&self) -> Result<MediaCleanupPreview> {
        Self::describe_cleanup(&self.cleanup_candidates()?)
    }

    fn describe_cleanup(candidates: &[(String,u64)]) -> Result<MediaCleanupPreview> {
        let bytes = candidates.iter().try_fold(0u64, |total, candidate| total.checked_add(candidate.1))
            .ok_or("音频清理空间计算超出范围。")?;
        Ok(MediaCleanupPreview { files: candidates.len(), bytes, token: hex_digest(&serde_json::to_vec(candidates)?) })
    }

    pub fn cleanup_unused_media(&mut self, token: &str) -> Result<MediaCleanupResult> {
        self.ensure_writable()?;
        let candidates = self.cleanup_candidates()?;
        if token != Self::describe_cleanup(&candidates)?.token { return Err("曲库资源已变化，请重新预览清理范围。".into()); }
        let tx = self.conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let has_real_songs = crate::table_exists(&tx, "real_song_tracks")?;
        let mut removable = Vec::with_capacity(candidates.len());
        for (hash, expected_len) in candidates {
            let still_referenced: bool = if has_real_songs {
                tx.query_row(
                    "SELECT EXISTS(SELECT 1 FROM songs WHERE audio_sha256 = ?1)
                     OR EXISTS(SELECT 1 FROM real_song_tracks WHERE sha256 = ?1)",
                    params![&hash],
                    |row| row.get(0),
                )?
            } else {
                tx.query_row(
                    "SELECT EXISTS(SELECT 1 FROM songs WHERE audio_sha256 = ?1)",
                    params![&hash],
                    |row| row.get(0),
                )?
            };
            if still_referenced {
                continue;
            }
            tx.execute("DELETE FROM media_assets WHERE sha256 = ?1", params![&hash])?;
            removable.push((hash, expected_len));
        }
        tx.commit()?;
        let mut out = MediaCleanupResult { files: 0, bytes: 0, failed: 0 };
        for (hash, expected_len) in removable {
            let path = self.assets.join(hash);
            if fs::symlink_metadata(&path).is_ok_and(|info| info.is_file() && info.len() == expected_len)
                && fs::remove_file(path).is_ok()
            { out.files += 1; out.bytes += expected_len; }
            else { out.failed += 1; }
        }
        Ok(out)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use stringnote_score::{PracticePack, decode_json};
    #[test]
    fn cleanup_keeps_audio_in_old_snapshot_but_removes_unreferenced_audio() {
        let temp = tempfile::tempdir().unwrap();
        let mut library = Library::open(temp.path()).unwrap();
        let add = |lib: &mut Library, bytes: &[u8]| lib.import(PracticePack {
            score: decode_json(br#"{"Title":"Keep","Lines":[{"Text":"test"}]}"#).unwrap(),
            audio: Some(bytes.to_vec()), backing: None,
        }).unwrap();
        let keep = add(&mut library, b"RIFF\x00\x00\x00\x00WAVE");
        let snapshot = library.create_manual_snapshot().unwrap();
        library.detach_backing(&keep.id, keep.revision).unwrap();
        let remove = add(&mut library, b"RIFF\x00\x00\x00\x00WAVEanother");
        library.detach_backing(&remove.id, remove.revision).unwrap();
        let preview = library.preview_media_cleanup().unwrap();
        assert_eq!(preview.files, 1);
        assert!(library.cleanup_unused_media("wrong").is_err());
        let done = library.cleanup_unused_media(&preview.token).unwrap();
        assert_eq!((done.files, done.failed), (1, 0));
        assert!(keep.audio_path.unwrap().is_file());
        assert!(!remove.audio_path.unwrap().exists());
        library.restore_snapshot(&snapshot.id).unwrap();
        assert!(library.load(&keep.id).unwrap().pack.audio.is_some());
    }

    #[test]
    fn cleanup_and_readonly_backup_tolerate_older_schema_v3_without_optional_tables() {
        let temp = tempfile::tempdir().unwrap();
        let mut library = Library::open(temp.path()).unwrap();
        let kept = library.import(PracticePack {
            score: decode_json(br#"{"Title":"Old","Lines":[{"Text":"a"}]}"#).unwrap(),
            audio: Some(b"RIFF\x00\x00\x00\x00WAVEkeep".to_vec()),
            backing: None,
        }).unwrap();
        let snapshot = library.create_manual_snapshot().unwrap();
        // Simulate a pre-real_song_tracks schema-v3 snapshot in snapshots/.
        let snap_path = temp.path().join("snapshots").join(&snapshot.id);
        {
            let conn = Connection::open(&snap_path).unwrap();
            conn.execute_batch(
                "DROP TABLE IF EXISTS real_song_tracks;
                 DROP TABLE IF EXISTS theory_notebook;
                 DROP TABLE IF EXISTS drill_progress;",
            )
            .unwrap();
        }
        library.detach_backing(&kept.id, kept.revision).unwrap();
        let preview = library.preview_media_cleanup().unwrap();
        assert_eq!(preview.files, 0, "audio referenced by pre-real_song_tracks snapshot must stay");

        // Open an older schema-v3 DB read-only and verify collections + backup export work.
        let ro_dir = tempfile::tempdir().unwrap();
        fs::create_dir_all(ro_dir.path().join("assets")).unwrap();
        fs::copy(&snap_path, ro_dir.path().join("stringnote.db")).unwrap();
        fs::copy(kept.audio_path.as_ref().unwrap(), ro_dir.path().join("assets").join(kept.audio_path.as_ref().unwrap().file_name().unwrap())).unwrap();
        let ro = Library::open_read_only(ro_dir.path()).unwrap();
        assert!(ro.real_song_tracks().unwrap().is_empty());
        assert!(ro.theory_notebook().unwrap().is_empty());
        assert!(ro.drill_progress().is_ok());
        assert_eq!(ro.preview_media_cleanup().unwrap().files, 0);
        assert!(!ro.export_backup().unwrap().is_empty());
    }
}
