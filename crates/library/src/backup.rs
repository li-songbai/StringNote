use crate::{Library, Result, drill_progress, hex_digest, notebook, real_song};
use crate::snapshots::{
    MAX_SNAPSHOT_DB_BYTES, copy_bounded_snapshot_db, ensure_snapshot_db_pages, ensure_snapshot_db_size,
};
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
    #[serde(default, skip_serializing_if = "Option::is_none")]
    notebook_cards: Option<usize>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    drill_records: Option<usize>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    real_songs: Option<usize>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct BackupSummary {
    pub songs: usize,
    pub assets: usize,
    pub notebook_cards: usize,
    pub drill_records: usize,
    pub real_songs: usize,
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

        let temp_dir = tempfile::tempdir()?;
        let snapshot_path = temp_dir.path().join("stringnote.db");
        let path_str = snapshot_path.to_str().ok_or("无法生成临时曲库备份路径。")?;
        // VACUUM INTO writes a separate snapshot; the source database may be read-only.
        self.conn
            .execute("VACUUM INTO ?1", rusqlite::params![path_str])?;
        ensure_snapshot_db_size(fs::metadata(&snapshot_path)?.len(), MAX_SNAPSHOT_DB_BYTES)?;
        let db_bytes = fs::read(&snapshot_path)?;

        let notebook_cards = notebook::read_notebook(&self.conn)?.len();
        let manifest = serde_json::to_vec_pretty(&BackupManifest {
            format: BACKUP_FORMAT.to_owned(),
            version: BACKUP_VERSION,
            songs,
            assets: asset_hashes.len(),
            notebook_cards: Some(notebook_cards),
            drill_records: Some(drill_progress::read_drill_progress(&self.conn)?.len()),
            real_songs: Some(real_song::list_tracks(&self.conn)?.len()),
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
        self.restore_backup_with_db_limit(bytes, MAX_SNAPSHOT_DB_BYTES)
    }

    fn restore_backup_with_db_limit(&mut self, bytes: &[u8], db_limit: u64) -> Result<BackupSummary> {
        self.ensure_writable()?;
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
            let db_file = archive
                .by_name("stringnote.db")
                .map_err(|_| "曲库备份缺少 stringnote.db。")?;
            ensure_snapshot_db_size(db_file.size(), db_limit)?;
            copy_bounded_snapshot_db(db_file, &mut staged_db, db_limit)?;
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
            if !matches!(version.as_str(), "1" | "2" | "3") {
                return Err("不支持此版本的弦笺实验曲库备份。".into());
            }
            if version != "3" {
                let tx = check.transaction()?;
                if version == "1" {
                    tx.execute_batch(crate::history::MIGRATION)?;
                }
                tx.execute_batch(crate::CATEGORY_MIGRATION)?;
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
            check.prepare("SELECT label FROM library_categories")?;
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

        // Older backups have no notebook table. Copy local cards into the staged
        // database before restoring, so they are not erased by an old score backup.
        check.execute_batch(notebook::NOTEBOOK_SCHEMA)?;
        let backup_cards = notebook::read_notebook(&check)?;
        if manifest.notebook_cards.is_some_and(|count| count != backup_cards.len()) {
            return Err("备份收集本的卡片数与清单不一致。".into());
        }
        let restored_cards = notebook::merge_notebooks(notebook::read_notebook(&self.conn)?, backup_cards);
        notebook::write_notebook(&check, &restored_cards)?;
        check.execute_batch(crate::custom_chords::CUSTOM_CHORDS_SCHEMA)?;
        let restored_chords = crate::custom_chords::merge_custom_chords(
            crate::custom_chords::read_custom_chords(&self.conn)?,
            crate::custom_chords::read_custom_chords(&check)?,
        );
        crate::custom_chords::write_custom_chords(&check, &restored_chords)?;
        check.execute_batch(drill_progress::DRILL_SCHEMA)?;
        let backup_drill = drill_progress::read_drill_progress(&check)?;
        if manifest.drill_records.is_some_and(|count| count != backup_drill.len()) {
            return Err("备份练功记录数量与清单不一致。".into());
        }
        let restored_drill = drill_progress::merge_drill_progress(drill_progress::read_drill_progress(&self.conn)?, backup_drill)?;
        drill_progress::write_drill_progress(&check, &restored_drill)?;
        check.execute_batch(real_song::DECK_SCHEMA)?;
        let backup_songs = real_song::list_tracks(&check)?.len();
        if manifest.real_songs.is_some_and(|count| count != backup_songs) {
            return Err("备份真歌数量与清单不一致。".into());
        }
        let real_songs = self.merge_local_real_songs(&mut check, &expected_hashes)?;
        // Migrations and merges may expand the DB. Verify the state we would actually
        // publish can still be saved as a future safety snapshot, before writing any assets.
        ensure_snapshot_db_pages(&check, db_limit)?;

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

        // Validate the entire ZIP first. Do not write even the first asset if
        // the current library cannot be kept as a restorable safety snapshot.
        self.create_safety_snapshot()?;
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
            notebook_cards: restored_cards.len(),
            drill_records: restored_drill.len(),
            real_songs,
        })
    }
}

fn valid_hash(hash: &str) -> bool {
    hash.len() == 64 && hash.bytes().all(|byte| byte.is_ascii_hexdigit())
}

#[cfg(test)]
mod tests {
    use super::*;
    use stringnote_score::{BackingMetadata, PracticePack, Score};

    #[test]
    fn rejects_oversize_archive_database_and_post_merge_growth_before_commit() {
        let source_dir = tempfile::tempdir().unwrap();
        let target_dir = tempfile::tempdir().unwrap();
        let mut source = Library::open(source_dir.path()).unwrap();
        let mut target = Library::open(target_dir.path()).unwrap();
        let card = |id: &str| crate::NotebookCard {
            id: id.into(),
            title: id.into(),
            tag: String::new(),
            body: "a".repeat(512 * 1024),
            summary: String::new(),
            snapshot: serde_json::json!({}),
        };
        source.save_theory_notebook(&[card("archive")]).unwrap();
        target.save_theory_notebook(&[card("local")]).unwrap();
        source.import(PracticePack {
            score: Score::new_lyric_score(),
            backing: Some(BackingMetadata::default()),
            audio: Some(b"RIFF\0\0\0\0WAVEfixture".to_vec()),
        }).unwrap();
        let existing = target.import(PracticePack {
            score: Score::new_lyric_score(), backing: None, audio: None,
        }).unwrap();

        let backup = source.export_backup().unwrap();
        let archive_db_size = ZipArchive::new(Cursor::new(&backup)).unwrap()
            .by_name("stringnote.db").unwrap().size();
        // Small budgets exercise both branches without hundreds of MiB of CI disk I/O.
        // The larger one permits the source DB but not the merged notebook.
        for limit in [archive_db_size - 1, archive_db_size + 256 * 1024] {
            let error = target.restore_backup_with_db_limit(&backup, limit).unwrap_err();
            assert!(error.to_string().contains("安全快照上限"), "{error}");
            assert!(target.load(&existing.id).is_ok());
            assert_eq!(target.theory_notebook().unwrap()[0].id, "local");
            assert!(target.list_snapshots().unwrap().is_empty());
            assert_eq!(fs::read_dir(&target.assets).unwrap().count(), 0);
        }
        let restored = target.restore_backup(&backup).unwrap();
        assert_eq!(restored.notebook_cards, 2);
        assert_eq!(restored.assets, 1);
        assert!(target.create_snapshot(true).is_ok());
    }
}
