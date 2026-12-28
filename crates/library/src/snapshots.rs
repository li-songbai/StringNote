use crate::{Library, Result, drill_progress, notebook, real_song};
use rusqlite::{Connection, OpenFlags, backup::{Backup, StepResult}, types::ValueRef};
use serde::Serialize;
use sha2::{Digest, Sha256};
use std::{collections::HashSet, fs, io::{self, Read, Write}, path::PathBuf, time::{SystemTime, UNIX_EPOCH}};
use tempfile::NamedTempFile;

const AUTO_KEEP: usize = 5;
const SAFETY_KEEP: usize = 15;
const AUTO_INTERVAL_MS: u64 = 24 * 60 * 60 * 1000;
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

// Compare persisted musical data rather than SQLite file bytes, which can change
// on checkpoint, reopen, or a no-op update even if the library contents do not.
fn snapshot_fingerprint(db: &Connection) -> Result<([u8; 32], bool)> {
    let mut digest = Sha256::new();
    let mut has_content = false;
    for (table, query) in [
        ("songs", "SELECT id, title, artist, category, content_json, audio_sha256, backing_json, legacy_id, history_step FROM songs ORDER BY id"),
        ("history_bpm", "SELECT * FROM history_bpm ORDER BY song_id, step"),
        ("song_history", "SELECT * FROM song_history ORDER BY song_id, step"),
        ("library_categories", "SELECT label FROM library_categories ORDER BY label COLLATE BINARY"),
        ("media_assets", "SELECT * FROM media_assets ORDER BY sha256"),
        ("real_song_tracks", "SELECT * FROM real_song_tracks ORDER BY sha256"),
        ("theory_notebook", "SELECT cards_json FROM theory_notebook WHERE trim(cards_json) <> '[]'"),
        ("library_custom_chords", "SELECT entries_json FROM library_custom_chords WHERE trim(entries_json) <> '[]'"),
        ("drill_progress", "SELECT log_json FROM drill_progress"),
    ] {
        digest.update(table.as_bytes());
        digest.update([0]);
        let exists: bool = db.query_row(
            "SELECT EXISTS(SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = ?1)",
            [table], |row| row.get(0),
        )?;
        // Older snapshots may omit optional collections. Absence and an empty
        // initialized collection represent the same state.
        if exists && (table != "drill_progress" || drill_progress::read_drill_progress(db)?.len() > 0) {
            let mut statement = db.prepare(query)?;
            let columns = statement.column_count();
            let mut rows = statement.query([])?;
            while let Some(row) = rows.next()? {
                has_content = true;
                digest.update([1]);
                for index in 0..columns {
                    match row.get_ref(index)? {
                        ValueRef::Null => digest.update([0]),
                        ValueRef::Integer(value) => {
                            digest.update([1]);
                            digest.update(value.to_le_bytes());
                        }
                        ValueRef::Real(value) => {
                            digest.update([2]);
                            digest.update(value.to_bits().to_le_bytes());
                        }
                        value @ (ValueRef::Text(bytes) | ValueRef::Blob(bytes)) => {
                            digest.update([if matches!(value, ValueRef::Text(_)) { 3 } else { 4 }]);
                            digest.update((bytes.len() as u64).to_le_bytes());
                            digest.update(bytes);
                        }
                    }
                }
            }
        }
        digest.update([0]);
    }
    let mut hash = [0; 32];
    hash.copy_from_slice(&digest.finalize());
    Ok((hash, has_content))
}

fn snapshot_time() -> Result<u64> {
    Ok(u64::try_from(SystemTime::now().duration_since(UNIX_EPOCH)?.as_millis())?)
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

    pub fn create_manual_snapshot(&self) -> Result<LibrarySnapshot> {
        self.create_snapshot_inner("manual", snapshot_time()?)
    }

    pub fn maybe_create_auto_snapshot(&self) -> Result<Option<LibrarySnapshot>> {
        self.maybe_create_auto_snapshot_at(snapshot_time()?)
    }

    fn maybe_create_auto_snapshot_at(&self, now: u64) -> Result<Option<LibrarySnapshot>> {
        if self.is_read_only() {
            return Ok(None);
        }
        let snapshots = self.list_snapshots()?;
        if snapshots.iter().find(|snapshot| snapshot.kind == "auto")
            .is_some_and(|last| now.saturating_sub(last.created_at) < AUTO_INTERVAL_MS)
        {
            return Ok(None);
        }
        ensure_snapshot_db_pages(&self.conn, MAX_SNAPSHOT_DB_BYTES)?;
        let (current, has_content) = snapshot_fingerprint(&self.conn)?;
        if let Some(last) = snapshots.first() {
            let path = self.snapshots_dir()?.join(&last.id);
            let old = (|| -> Result<_> {
                let metadata = fs::symlink_metadata(&path)?;
                if !metadata.is_file() { return Err("历史快照不是普通文件。".into()); }
                ensure_snapshot_db_size(metadata.len(), MAX_SNAPSHOT_DB_BYTES)?;
                let previous = Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_ONLY)?;
                previous.pragma_update(None, "trusted_schema", false)?;
                snapshot_fingerprint(&previous)
            })();
            if old.is_ok_and(|(hash, _)| hash == current) {
                return Ok(None);
            }
        } else if !has_content {
            return Ok(None);
        }
        self.create_snapshot_inner("auto", now).map(Some)
    }

    pub(super) fn create_safety_snapshot(&self) -> Result<()> {
        self.create_snapshot_inner("safety", snapshot_time()?)
            .map(|_| ())
            .map_err(|error| format!("无法保存恢复前的安全快照，已取消恢复：{error}").into())
    }

    fn create_snapshot_inner(&self, kind: &str, millis: u64) -> Result<LibrarySnapshot> {
        self.ensure_writable()?;
        ensure_snapshot_db_pages(&self.conn, MAX_SNAPSHOT_DB_BYTES)?;
        let directory = self.snapshots_dir()?;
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
        if kind == "auto" || kind == "safety" {
            let keep = if kind == "auto" { AUTO_KEEP } else { SAFETY_KEEP };
            for old in self
                .list_snapshots()?
                .into_iter()
                .filter(|old| old.id != id && old.kind == kind)
                .skip(keep - 1)
            {
                let _ = fs::remove_file(directory.join(old.id));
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
                if !crate::verify_file_sha256(&media, size as u64, &hash)? {
                    return Err("历史快照的伴奏资源未通过校验。".into());
                }
                hashes.insert(hash);
            }
            hashes
        };

        // Keep independently managed collections, just as on full backup restore.
        check.execute_batch(crate::history::BPM_SCHEMA)?;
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
        copy_database(&check, &mut self.conn)?;
        let _ = self.conn.pragma_update(None, "journal_mode", "WAL");
        Ok(())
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
        let entry = add(&mut library, "snapshot score");
        let manual = library.create_manual_snapshot().unwrap();
        let start = 1_800_000_000_000;
        let mut revision = entry.revision;
        for day in 0..(AUTO_KEEP as u64 + 2) {
            revision = library.edit(&entry.id, revision, |score| {
                score.title = format!("snapshot score {day}");
                Ok(())
            }).unwrap().revision;
            assert!(library.maybe_create_auto_snapshot_at(start + day * AUTO_INTERVAL_MS).unwrap().is_some());
        }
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

    #[test]
    fn automatic_snapshots_require_changes_and_a_full_day_even_after_restart() {
        let temp = tempfile::tempdir().unwrap();
        let mut library = Library::open(temp.path()).unwrap();
        let start = 1_800_000_000_000;
        assert!(library.maybe_create_auto_snapshot_at(start).unwrap().is_none());
        library.create_category("initial").unwrap();
        let first = library.maybe_create_auto_snapshot_at(start).unwrap().unwrap();
        library.create_category("modified").unwrap();
        assert!(library.maybe_create_auto_snapshot_at(start + 1_000).unwrap().is_none());
        drop(library);

        let library = Library::open(temp.path()).unwrap();
        assert!(library.maybe_create_auto_snapshot_at(start + AUTO_INTERVAL_MS - 1).unwrap().is_none());
        assert!(library.maybe_create_auto_snapshot_at(start + AUTO_INTERVAL_MS).unwrap().is_some());
        let snapshots = library.list_snapshots().unwrap();
        assert_eq!(snapshots.len(), 2);
        assert!(snapshots.iter().any(|item| item.id == first.id));
        drop(library);

        let library = Library::open(temp.path()).unwrap();
        assert!(library.maybe_create_auto_snapshot_at(start + 2 * AUTO_INTERVAL_MS).unwrap().is_none());
        assert_eq!(library.list_snapshots().unwrap().len(), 2);
    }

    #[test]
    fn explicit_snapshots_bypass_the_cooldown_without_creating_duplicate_auto_snapshots() {
        let temp = tempfile::tempdir().unwrap();
        let mut library = Library::open(temp.path()).unwrap();
        library.create_category("initial").unwrap();
        let start = 1_800_000_000_000;
        let manual = library.create_snapshot_inner("manual", start).unwrap();
        assert!(library.maybe_create_auto_snapshot_at(start + 1).unwrap().is_none());
        library.create_category("modified").unwrap();
        let auto = library.maybe_create_auto_snapshot_at(start + 2).unwrap().unwrap();
        let safety = library.create_snapshot_inner("safety", start + 3).unwrap();
        assert!(library.maybe_create_auto_snapshot_at(start + AUTO_INTERVAL_MS + 2).unwrap().is_none());
        let snapshots = library.list_snapshots().unwrap();
        assert_eq!(snapshots.len(), 3);
        for retained in [manual, auto, safety] {
            assert!(snapshots.iter().any(|item| item.id == retained.id));
        }
    }
}
