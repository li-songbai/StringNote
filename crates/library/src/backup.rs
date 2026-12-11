use crate::{Library, Result, hex_digest};
use rusqlite::{
    Connection,
    backup::{Backup, StepResult},
};
use serde::{Deserialize, Serialize};
use std::{
    collections::HashSet,
    fs,
    io::{Cursor, Read, Write},
};
use tempfile::NamedTempFile;
use zip::{CompressionMethod, ZipArchive, ZipWriter, write::SimpleFileOptions};

const BACKUP_FORMAT: &str = "stringnote-library-backup";
const BACKUP_VERSION: u32 = 1;
const MAX_ENTRIES: usize = 4096;
const MAX_RESTORE_BYTES: u128 = 512 * 1024 * 1024;

#[derive(Serialize, Deserialize)]
struct BackupManifest {
    format: String,
    version: u32,
    songs: usize,
    assets: usize,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct BackupSummary {
    pub songs: usize,
    pub assets: usize,
}

impl Library {
    pub fn export_backup(&self) -> Result<Vec<u8>> {
        let songs: usize = self
            .conn
            .query_row("SELECT COUNT(*) FROM songs", [], |row| row.get::<_, i64>(0))?
            as usize;
        let mut stmt = self
            .conn
            .prepare("SELECT sha256 FROM media_assets ORDER BY sha256")?;
        let asset_hashes: Vec<String> = stmt
            .query_map([], |row| row.get(0))?
            .collect::<rusqlite::Result<_>>()?;
        drop(stmt);

        let snapshot = NamedTempFile::new_in(&self.directory)?;
        let snapshot_path = snapshot.into_temp_path();
        let path_str = snapshot_path.to_str().ok_or("无法生成临时曲库备份路径。")?;
        // VACUUM INTO requires the target file not to exist yet.
        fs::remove_file(&snapshot_path)?;
        self.conn
            .execute("VACUUM INTO ?1", rusqlite::params![path_str])?;
        let db_bytes = fs::read(&snapshot_path)?;
        let _ = snapshot_path.close();

        let manifest = serde_json::to_vec_pretty(&BackupManifest {
            format: BACKUP_FORMAT.to_owned(),
            version: BACKUP_VERSION,
            songs,
            assets: asset_hashes.len(),
        })?;
        let mut total = db_bytes.len() as u128 + manifest.len() as u128;
        if total > MAX_RESTORE_BYTES || asset_hashes.len() + 2 > MAX_ENTRIES {
            return Err("曲库超出整库备份容量。".into());
        }

        let mut buffer = Cursor::new(Vec::new());
        {
            let mut zip = ZipWriter::new(&mut buffer);
            let deflated =
                SimpleFileOptions::default().compression_method(CompressionMethod::Deflated);
            let stored = SimpleFileOptions::default().compression_method(CompressionMethod::Stored);

            zip.start_file("manifest.json", deflated)?;
            zip.write_all(&manifest)?;

            zip.start_file("stringnote.db", deflated)?;
            zip.write_all(&db_bytes)?;

            for hash in &asset_hashes {
                if !valid_hash(hash) {
                    return Err("曲库包含非法的资源摘要。".into());
                }
                let asset_path = self.assets.join(hash);
                let data = fs::read(&asset_path)
                    .map_err(|_| format!("备份失败：缺少伴奏资源 {hash}。"))?;
                total += data.len() as u128;
                if total > MAX_RESTORE_BYTES || hex_digest(&data) != *hash {
                    return Err("备份超过 512 MiB 或伴奏资源校验失败。".into());
                }
                zip.start_file(format!("assets/{hash}"), stored)?;
                zip.write_all(&data)?;
            }
            zip.finish()?;
        }
        let bytes = buffer.into_inner();
        if bytes.len() as u128 > MAX_RESTORE_BYTES {
            return Err("曲库超出整库备份容量。".into());
        }
        Ok(bytes)
    }

    pub fn restore_backup(&mut self, bytes: &[u8]) -> Result<BackupSummary> {
        let mut archive = ZipArchive::new(Cursor::new(bytes))
            .map_err(|_| "无法读取曲库备份文件，请确认它是有效的 .zip 备份包。")?;
        if archive.len() > MAX_ENTRIES
            || archive
                .decompressed_size()
                .is_none_or(|size| size > MAX_RESTORE_BYTES)
        {
            return Err("曲库备份包条目过多。".into());
        }

        let manifest: BackupManifest = {
            let mut file = archive
                .by_name("manifest.json")
                .map_err(|_| "曲库备份缺少 manifest.json。")?;
            let mut text = String::new();
            file.by_ref().take(65_537).read_to_string(&mut text)?;
            if text.len() > 65_536 {
                return Err("曲库备份清单过大。".into());
            }
            serde_json::from_str(&text).map_err(|_| "曲库备份 manifest.json 格式无效。")?
        };
        if manifest.format != BACKUP_FORMAT || manifest.version != BACKUP_VERSION {
            return Err("不支持的曲库备份格式或版本。".into());
        }

        let mut staged_db = NamedTempFile::new_in(&self.directory)?;
        {
            let mut db_file = archive
                .by_name("stringnote.db")
                .map_err(|_| "曲库备份缺少 stringnote.db。")?;
            std::io::copy(&mut db_file, &mut staged_db)?;
            staged_db.flush()?;
        }

        let mut check = Connection::open(staged_db.path())
            .map_err(|_| "备份中的 stringnote.db 无法作为 SQLite 数据库打开。")?;
        check.pragma_update(None, "trusted_schema", false)?;
        let (songs, expected_hashes) = {
            let version: String = check
                .query_row(
                    "SELECT value FROM schema_meta WHERE key = 'version'",
                    [],
                    |row| row.get(0),
                )
                .map_err(|_| "备份中的数据库缺少有效的弦笺版本标记。")?;
            if version != "1" && version != "2" {
                return Err("不支持此版本的弦笺实验曲库备份。".into());
            }
            if version == "1" {
                let tx = check.transaction()?;
                tx.execute_batch(crate::history::MIGRATION)?;
                tx.commit()?;
            }
            let integrity: String =
                check.query_row("PRAGMA integrity_check(1)", [], |row| row.get(0))?;
            if integrity != "ok"
                || check
                    .prepare("PRAGMA foreign_key_check")?
                    .query([])?
                    .next()?
                    .is_some()
            {
                return Err("曲库备份数据库完整性校验失败。".into());
            }
            check.prepare("SELECT content_json, revision, history_step, audio_sha256, backing_json FROM songs")?;
            check.prepare("SELECT snapshot FROM song_history")?;
            check.prepare("SELECT rowid FROM songs_fts")?;
            let songs: usize = check
                .query_row("SELECT COUNT(*) FROM songs", [], |row| row.get::<_, i64>(0))?
                as usize;
            let mut stmt = check.prepare("SELECT sha256 FROM media_assets")?;
            let hashes: HashSet<String> = stmt
                .query_map([], |row| row.get(0))?
                .collect::<rusqlite::Result<_>>()?;
            (songs, hashes)
        };
        if (manifest.songs, manifest.assets) != (songs, expected_hashes.len()) {
            return Err("曲库备份内容与清单不一致。".into());
        }

        let mut extracted_assets: Vec<(String, Vec<u8>)> =
            Vec::with_capacity(expected_hashes.len());
        for hash in &expected_hashes {
            if !valid_hash(hash) {
                return Err("曲库备份包含非法的资源摘要。".into());
            }
            let entry_name = format!("assets/{hash}");
            let mut entry = archive
                .by_name(&entry_name)
                .map_err(|_| format!("曲库备份缺少伴奏资源 {hash}。"))?;
            let mut data = Vec::new();
            entry.read_to_end(&mut data)?;
            if hex_digest(&data) != *hash {
                return Err(format!("伴奏资源 {hash} 校验失败，备份文件可能已损坏。").into());
            }
            extracted_assets.push((hash.clone(), data));
        }

        for (hash, data) in &extracted_assets {
            let target = self.assets.join(hash);
            if !fs::read(&target).is_ok_and(|current| hex_digest(&current) == *hash) {
                let mut tmp = NamedTempFile::new_in(&self.assets)?;
                tmp.write_all(data)?;
                tmp.as_file().sync_all()?;
                tmp.persist(&target).map_err(|error| error.error)?;
            }
        }

        // An incomplete SQLite backup rolls back the destination transaction on drop.
        let restore = Backup::new(&check, &mut self.conn)?;
        if !matches!(restore.step(-1)?, StepResult::Done) {
            return Err("曲库正在使用中，请稍后重试恢复。".into());
        }

        Ok(BackupSummary {
            songs,
            assets: extracted_assets.len(),
        })
    }
}

fn valid_hash(hash: &str) -> bool {
    hash.len() == 64 && hash.bytes().all(|byte| byte.is_ascii_hexdigit())
}
