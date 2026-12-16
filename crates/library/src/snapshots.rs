use crate::{Library, Result, drill_progress, hex_digest, notebook, real_song};
use rusqlite::{Connection, OpenFlags, backup::{Backup, StepResult}};
use serde::Serialize;
use std::{collections::HashSet, fs, io::{self, Read, Write}, path::PathBuf, time::{SystemTime, UNIX_EPOCH}};
use tempfile::NamedTempFile;

const AUTO_KEEP: usize = 5;
const SAFETY_KEEP: usize = 15;
pub(super) const MAX_SNAPSHOT_DB_BYTES: u64 = 128 * 1024 * 1024;

pub(super) fn ensure_snapshot_db_size(bytes: u64, limit: u64) -> Result<()> {
    if bytes > limit {
        let label = if limit.is_multiple_of(1024 * 1024) {
            format!("{} MiB", limit / (1024 * 1024))
        } else {
            format!("{limit} 字节")
        };
        return Err(format!("曲库数据库超过安全快照上限（{label}）。").into());
    }
    Ok(())
}

pub(super) fn copy_bounded_snapshot_db(source: impl Read, destination: &mut impl Write, limit: u64) -> Result<()> {
    ensure_snapshot_db_size(io::copy(&mut source.take(limit + 1), destination)?, limit)
}

pub(super) fn ensure_snapshot_db_pages(db: &Connection, limit: u64) -> Result<()> {
    let pages: u32 = db.pragma_query_value(None, "page_count", |row| row.get(0))?;
    let page_size: u32 = db.pragma_query_value(None, "page_size", |row| row.get(0))?;
    ensure_snapshot_db_size(u64::from(pages) * u64::from(page_size), limit)
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LibrarySnapshot {
    pub id: String,
    pub created_at: u64,
    pub kind: &'static str,
}

pub(super) fn parse_snapshot(id: &str) -> Option<LibrarySnapshot> {
    let (kind, stamp) = id.strip_suffix(".db")?.split_once('-')?;
    let kind = match kind { "auto" => "auto", "manual" => "manual", "safety" => "safety", _ => return None };
    let (date, token) = stamp.split_once('-')?;
    if date.len() != 13 || !date.bytes().all(|ch| ch.is_ascii_digit())
        || token.len() != 32 || !token.bytes().all(|ch| ch.is_ascii_hexdigit()) { return None; }
    Some(LibrarySnapshot { id: id.into(), created_at: date.parse().ok()?, kind })
}

pub(super) fn copy_database(source: &Connection, destination: &mut Connection) -> Result<()> {
    let backup = Backup::new(source, destination)?;
    if !matches!(backup.step(-1)?, StepResult::Done) {
        return Err("曲库正在使用中，请稍后重试快照。".into());
    }
    Ok(())
}

impl Library {
    pub(super) fn snapshots_dir(&self) -> Result<PathBuf> {
        let path = self.directory.join("snapshots");
        if !self.is_read_only() {
            fs::create_dir_all(&path)?;
        }
        let canonical = path.canonicalize()?;
        if canonical.parent() != Some(self.directory.canonicalize()?.as_path())
            || canonical.file_name().and_then(|name| name.to_str()) != Some("snapshots")
            || !fs::symlink_metadata(&path)?.is_dir()
        {
            return Err("快照目录不在当前曲库中。".into());
        }
        Ok(canonical)
    }

    pub fn list_snapshots(&self) -> Result<Vec<LibrarySnapshot>> {
        let mut out = Vec::new();
        if self.is_read_only() {
            match fs::symlink_metadata(self.directory.join("snapshots")) {
                Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(out),
                Err(error) => return Err(error.into()),
                Ok(_) => {}
            }
        }
        for entry in fs::read_dir(self.snapshots_dir()?)? {
            let entry = entry?;
            if !entry.file_type()?.is_file() { continue; }
            if let Some(snapshot) = entry.file_name().to_str().and_then(parse_snapshot) {
                out.push(snapshot);
            }
        }
        out.sort_unstable_by(|a, b| b.created_at.cmp(&a.created_at).then_with(|| b.id.cmp(&a.id)));
        Ok(out)
    }

    pub fn create_snapshot(&self, manual: bool) -> Result<LibrarySnapshot> {
        self.create_snapshot_inner(if manual { "manual" } else { "auto" })
    }

    pub(super) fn create_safety_snapshot(&self) -> Result<()> {
        self.create_snapshot_inner("safety")
            .map(|_| ())
            .map_err(|error| format!("无法保存恢复前的安全快照，已取消恢复：{error}").into())
    }

    fn create_snapshot_inner(&self, kind: &str) -> Result<LibrarySnapshot> {
        self.ensure_writable()?;
        ensure_snapshot_db_pages(&self.conn, MAX_SNAPSHOT_DB_BYTES)?;
        let directory = self.snapshots_dir()?;
        let millis = SystemTime::now().duration_since(UNIX_EPOCH)?.as_millis();
        let id = format!("{kind}-{millis:013}-{}.db", uuid::Uuid::new_v4().simple());
        let snapshot = parse_snapshot(&id).ok_or("无法生成历史快照编号。")?;
        let tmp = NamedTempFile::new_in(&directory)?;
        {
            let mut destination = Connection::open(tmp.path())?;
            destination.pragma_update(None, "journal_mode", "DELETE")?;
            copy_database(&self.conn, &mut destination)?;
        }
        ensure_snapshot_db_size(tmp.as_file().metadata()?.len(), MAX_SNAPSHOT_DB_BYTES)?;
        tmp.as_file().sync_all()?;
        tmp.persist_noclobber(directory.join(&id))?;
        let mut auto = (kind == "auto") as usize;
        let mut safety = (kind != "auto") as usize;
        for old in self.list_snapshots()?.into_iter().filter(|old| old.id != id) {
            let (total, max) = if old.kind == "auto" { (&mut auto, AUTO_KEEP) }
                else { (&mut safety, SAFETY_KEEP) };
            if *total >= max {
                let _ = fs::remove_file(directory.join(old.id));
            } else {
                *total += 1;
            }
        }
        Ok(snapshot)
    }

    pub fn restore_snapshot(&mut self, id: &str) -> Result<()> {
        self.ensure_writable()?;
        parse_snapshot(id).ok_or("历史快照编号无效。")?;
        let directory = self.snapshots_dir()?;
        let source = directory.join(id);
        if !fs::symlink_metadata(&source)?.is_file() || source.canonicalize()?.parent() != Some(directory.as_path()) {
            return Err("历史快照不在曲库快照目录中。".into());
        }
        let source = fs::File::open(source)?;
        let mut stage = NamedTempFile::new_in(&self.directory)?;
        ensure_snapshot_db_size(source.metadata()?.len(), MAX_SNAPSHOT_DB_BYTES)?;
        copy_bounded_snapshot_db(source, &mut stage, MAX_SNAPSHOT_DB_BYTES)?;
        stage.flush()?;
        let mut check = Connection::open_with_flags(stage.path(), OpenFlags::SQLITE_OPEN_READ_WRITE)?;
        check.pragma_update(None, "trusted_schema", false)?;
        let version: String = check.query_row("SELECT value FROM schema_meta WHERE key = 'version'", [], |row| row.get(0))?;
        if version != "3"
            || check.query_row("PRAGMA integrity_check(1)", [], |row| row.get::<_, String>(0))? != "ok"
            || check.prepare("PRAGMA foreign_key_check")?.query([])?.next()?.is_some()
        {
            return Err("历史快照格式不匹配或已损坏，当前曲库未修改。".into());
        }
        check.prepare("SELECT content_json, revision, history_step, audio_sha256, backing_json FROM songs")?;
        check.prepare("SELECT snapshot FROM song_history")?;
        check.prepare("SELECT rowid FROM songs_fts")?;
        check.prepare("SELECT label FROM library_categories")?;
        check.execute_batch(real_song::DECK_SCHEMA)?;
        // Local snapshots share media by reference, not by whether it was once registered.
        crate::media_cleanup::remove_unreferenced_rows(&check)?;
        let hashes = {
            let mut query = check.prepare("SELECT sha256, size FROM media_assets")?;
            let mut entries = query.query([])?;
            let mut hashes = HashSet::new();
            while let Some(row) = entries.next()? {
                let hash: String = row.get(0)?;
                let size: i64 = row.get(1)?;
                if hash.len() != 64 || !hash.bytes().all(|ch| ch.is_ascii_hexdigit())
                    || !(1..=crate::MAX_DECK_AUDIO_BYTES as i64).contains(&size)
                {
                    return Err("历史快照包含无效伴奏索引。".into());
                }
                let media = self.assets.join(&hash);
                let metadata = fs::symlink_metadata(&media).map_err(|_| "历史快照的伴奏资源缺失，当前曲库未修改。")?;
                if !metadata.is_file() || metadata.len() != size as u64 {
                    return Err("历史快照的伴奏资源大小不匹配。".into());
                }
                let mut bytes = Vec::new();
                fs::File::open(media)?.take(size as u64 + 1).read_to_end(&mut bytes)?;
                if bytes.len() as i64 != size || hex_digest(&bytes) != hash {
                    return Err("历史快照的伴奏资源未通过校验。".into());
                }
                hashes.insert(hash);
            }
            hashes
        };

        // Keep independently managed collections, just as on full backup restore.
        check.execute_batch(notebook::NOTEBOOK_SCHEMA)?;
        check.execute_batch(crate::custom_chords::CUSTOM_CHORDS_SCHEMA)?;
        check.execute_batch(drill_progress::DRILL_SCHEMA)?;
        check.execute_batch(real_song::DECK_SCHEMA)?;
        let cards = notebook::merge_notebooks(notebook::read_notebook(&self.conn)?, notebook::read_notebook(&check)?);
        notebook::write_notebook(&check, &cards)?;
        let custom = crate::custom_chords::merge_custom_chords(
            crate::custom_chords::read_custom_chords(&self.conn)?,
            crate::custom_chords::read_custom_chords(&check)?,
        );
        crate::custom_chords::write_custom_chords(&check, &custom)?;
        let drills = drill_progress::merge_drill_progress(drill_progress::read_drill_progress(&self.conn)?, drill_progress::read_drill_progress(&check)?)?;
        drill_progress::write_drill_progress(&check, &drills)?;
        self.merge_local_real_songs(&mut check, &hashes)?;
        // Keeping local collections can grow the restored database past the copy's original size.
        ensure_snapshot_db_pages(&check, MAX_SNAPSHOT_DB_BYTES)?;

        self.create_safety_snapshot()?;
        copy_database(&check, &mut self.conn)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use stringnote_score::{PracticePack, decode_json};

    #[test]
    fn snapshot_limit_is_inclusive_and_the_copy_stops_at_the_first_excess_byte() {
        assert!(ensure_snapshot_db_size(MAX_SNAPSHOT_DB_BYTES, MAX_SNAPSHOT_DB_BYTES).is_ok());
        assert!(ensure_snapshot_db_size(MAX_SNAPSHOT_DB_BYTES + 1, MAX_SNAPSHOT_DB_BYTES).is_err());
        let mut exact = Vec::new();
        copy_bounded_snapshot_db(&[1u8; 8][..], &mut exact, 8).unwrap();
        assert_eq!(exact.len(), 8);
        let mut excessive = Vec::new();
        assert!(copy_bounded_snapshot_db(&[1u8; 32][..], &mut excessive, 8).is_err());
        assert_eq!(excessive.len(), 9);
    }
    #[test]
    fn rolls_automatic_snapshots_and_saves_current_library_before_restore() {
        let temp = tempfile::tempdir().unwrap();
        let mut library = Library::open(temp.path()).unwrap();
        let add = |library: &mut Library, title: &str| {
            let json = serde_json::json!({"Title":title,"Lines":[{"Text":"test"}]});
            library.import(PracticePack {
                score: decode_json(json.to_string().as_bytes()).unwrap(), backing: None, audio: None,
            }).unwrap()
        };
        add(&mut library, "snapshot score");
        let manual = library.create_snapshot(true).unwrap();
        for _ in 0..(AUTO_KEEP + 2) { library.create_snapshot(false).unwrap(); }
        let list = library.list_snapshots().unwrap();
        assert_eq!(list.iter().filter(|item| item.kind == "auto").count(), AUTO_KEEP);
        assert!(list.iter().any(|item| item.id == manual.id));
        add(&mut library, "post-snapshot score");
        assert!(library.restore_snapshot("../elsewhere.db").is_err());
        assert_eq!(library.search("").unwrap().len(), 2);
        library.restore_snapshot(&manual.id).unwrap();
        assert_eq!(library.search("").unwrap().len(), 1);
        let before = library.list_snapshots().unwrap().into_iter().find(|item| item.kind == "safety").unwrap();
        library.restore_snapshot(&before.id).unwrap();
        assert_eq!(library.search("").unwrap().len(), 2);
    }
}
