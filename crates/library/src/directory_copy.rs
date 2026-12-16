use crate::{Library, Result, snapshots::{copy_database, parse_snapshot}};
use rusqlite::Connection;
use sha2::{Digest, Sha256};
use std::{fs, io::{Read, Write}, path::Path};
use tempfile::Builder;

fn valid_hash(name: &str) -> bool {
    name.len() == 64 && name.bytes().all(|ch| ch.is_ascii_digit() || (b'a'..=b'f').contains(&ch))
}

fn copy_checked(source: &Path, target: &Path, expected_hash: Option<&str>) -> Result<()> {
    let source_meta = fs::symlink_metadata(source)?;
    if !source_meta.is_file() { return Err("曲库资源不是普通文件，已停止复制。".into()); }
    let mut input = fs::File::open(source)?;
    let mut output = fs::OpenOptions::new().create_new(true).write(true).open(target)?;
    let mut hash = Sha256::new();
    let mut buffer = vec![0u8; 64 * 1024];
    let mut copied = 0u64;
    loop {
        let count = input.read(&mut buffer)?;
        if count == 0 { break; }
        copied += count as u64;
        if copied > source_meta.len() { return Err("复制过程中源文件发生变化。".into()); }
        output.write_all(&buffer[..count])?;
        if expected_hash.is_some() { hash.update(&buffer[..count]); }
    }
    if copied != source_meta.len() {
        return Err("复制后的文件长度与原文件不一致。".into());
    }
    if let Some(expected) = expected_hash {
        let actual: String = hash.finalize().iter().map(|byte| format!("{byte:02x}")).collect();
        if actual != expected { return Err(format!("曲库音频校验失败：{expected}。").into()); }
    }
    output.sync_all()?;
    Ok(())
}

impl Library {
    /// Copy the live SQLite database and the app-owned assets into a newly created child.
    /// No source files or existing target files are replaced.
    pub fn copy_to_new_directory(&self, parent: &Path) -> Result<std::path::PathBuf> {
        let source_root = self.directory.canonicalize()?;
        let parent = parent.canonicalize()?;
        if !parent.is_dir() || parent.starts_with(&source_root) {
            return Err("请选择当前曲库之外的上级目录。".into());
        }
        let target = parent.join(format!("StringNote-Library-{}", uuid::Uuid::new_v4().simple()));
        let staged = Builder::new().prefix(".stringnote-copy-").tempdir_in(&parent)?;
        let staged_path = staged.path();
        let db_path = staged_path.join("stringnote.db");
        {
            let mut db = Connection::open(&db_path)?;
            copy_database(&self.conn, &mut db)?;
            if db.query_row("PRAGMA quick_check", [], |row| row.get::<_, String>(0))? != "ok" {
                return Err("曲库数据库复制后未通过校验。".into());
            }
            db.pragma_update(None, "journal_mode", "DELETE")?;
            db.close().map_err(|(_, error)| error)?;
        }
        fs::OpenOptions::new().write(true).open(&db_path)?.sync_all()?;

        for part in ["assets", "snapshots", "soundfonts"] {
            let from = source_root.join(part);
            let to = staged_path.join(part);
            fs::create_dir(&to)?;
            let info = match fs::symlink_metadata(&from) {
                Ok(info) => info,
                Err(error) if error.kind() == std::io::ErrorKind::NotFound && part != "assets" => continue,
                Err(error) => return Err(error.into()),
            };
            let canonical = from.canonicalize()?;
            if !info.is_dir() || canonical.parent() != Some(source_root.as_path())
                || canonical.file_name() != from.file_name()
            {
                return Err("曲库资源目录不在原曲库内，已停止迁移。".into());
            }
            for entry in fs::read_dir(from)? {
                let entry = entry?;
                let name = entry.file_name();
                let Some(text) = name.to_str() else { continue; };
                let expected_hash = match part {
                    "assets" if valid_hash(text) => Some(text),
                    "snapshots" if parse_snapshot(text).is_some() => None,
                    "soundfonts" if matches!(text, "steel.tone" | "nylon.tone" | "electric.tone" | "overdrive.tone" | "tone-shaping") => None,
                    _ => continue,
                };
                copy_checked(&entry.path(), &to.join(&name), expected_hash)?;
            }
        }

        {
        let db = Connection::open_with_flags(&db_path, rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY)?;
        let mut query = db.prepare("SELECT sha256, size FROM media_assets")?;
        let mut rows = query.query([])?;
        while let Some(row) = rows.next()? {
            let hash: String = row.get(0)?;
            let size: i64 = row.get(1)?;
            if !valid_hash(&hash) || size <= 0 ||
                !fs::metadata(staged_path.join("assets").join(&hash)).is_ok_and(|info| info.is_file() && info.len() == size as u64) {
                return Err("迁移副本缺少曲库音频，不会切换目录。".into());
            }
        }
        }
        if target.exists() { return Err("迁移目标已经存在，不会覆盖。".into()); }
        fs::rename(staged_path, &target)?;
        Ok(target)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use stringnote_score::{PracticePack, decode_json};
    #[test]
    fn directory_copy_preserves_source_and_audio() {
        let temp = tempfile::tempdir().unwrap();
        let source_path = temp.path().join("old");
        let parent = temp.path().join("destination");
        fs::create_dir(&parent).unwrap();
        fs::write(parent.join("unrelated.txt"), b"keep").unwrap();
        let mut library = Library::open(&source_path).unwrap();
        let entry = library.import(PracticePack {
            score: decode_json(r#"{"Title":"搬库测试","Lines":[{"Text":"test"}]}"#.as_bytes()).unwrap(),
            backing: None, audio: Some(b"RIFF\x00\x00\x00\x00WAVE".to_vec()),
        }).unwrap();
        library.create_manual_snapshot().unwrap();
        assert!(library.copy_to_new_directory(&source_path).is_err());
        let target = library.copy_to_new_directory(&parent).unwrap();
        let copy = Library::open(&target).unwrap();
        assert_eq!(copy.load(&entry.id).unwrap().pack.audio, entry.pack.audio);
        assert_eq!(library.load(&entry.id).unwrap().pack.score.title, "搬库测试");
        assert_eq!(copy.list_snapshots().unwrap().len(), 1);
        assert_eq!(fs::read(parent.join("unrelated.txt")).unwrap(), b"keep");
    }
}
