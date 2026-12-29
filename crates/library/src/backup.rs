use crate::{Library, Result, drill_progress, notebook, real_song, validate};
use crate::snapshots::{
    MAX_SNAPSHOT_DB_BYTES, copy_bounded_snapshot_db, ensure_snapshot_db_pages, ensure_snapshot_db_size,
};
use crate::validate::ValidationSource;
use rusqlite::{
    Connection,
    backup::{Backup, StepResult},
};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    collections::HashSet,
    fs,
    io::{self, Cursor, Read, Seek, SeekFrom, Write},
    path::{Path, PathBuf},
};
use tempfile::NamedTempFile;
use zip::{CompressionMethod, ZipArchive, ZipWriter, write::SimpleFileOptions};

const BACKUP_FORMAT: &str = "stringnote-library-backup";
const BACKUP_VERSION: u32 = 1;
const MAX_ENTRIES: usize = 4096;
const MAX_BACKUP_BYTES: u64 = 512 * 1024 * 1024;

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
        Ok(self.write_backup(Cursor::new(Vec::new()))?.into_inner())
    }

    pub fn export_backup_to_path(&self, path: &Path) -> Result<()> {
        validate_zip_path(path)?;
        let name = path.file_name().ok_or("请选择有效的备份文件名。")?;
        let parent = path.parent().ok_or("请选择有效的备份目录。")?.canonicalize()?;
        if parent.starts_with(self.directory.canonicalize()?) {
            return Err("请将备份保存到曲库目录之外。".into());
        }
        let target = parent.join(name);
        match fs::symlink_metadata(&target) {
            Ok(info) if !info.is_file() => return Err("备份目标不是普通文件。".into()),
            Ok(_) => {}
            Err(error) if error.kind() == io::ErrorKind::NotFound => {}
            Err(error) => return Err(error.into()),
        }
        let mut staged = NamedTempFile::new_in(parent)?;
        self.write_backup(staged.as_file_mut())?.sync_all()?;
        staged.persist(target).map_err(|error| error.error)?;
        Ok(())
    }

    fn write_backup<W: Write + Seek>(&self, output: W) -> Result<W> {
        let temp_dir = if self.is_read_only() {
            tempfile::tempdir()?
        } else {
            tempfile::tempdir_in(&self.directory)?
        };
        let snapshot_path = temp_dir.path().join("stringnote.db");
        let path_str = snapshot_path.to_str().ok_or("无法生成临时曲库备份路径。")?;
        // VACUUM INTO writes a separate snapshot; the source database may be read-only.
        self.conn
            .execute("VACUUM INTO ?1", rusqlite::params![path_str])?;
        let manifest;
        let assets;
        {
            let snapshot = Connection::open(&snapshot_path)?;
            snapshot.pragma_update(None, "trusted_schema", false)?;
            // This copy includes no historic snapshot files, so their unreferenced
            // audio must not count toward the live library export. Leave the live tables alone.
            crate::media_cleanup::remove_unreferenced_rows(&snapshot)?;
            // R6: Validate every song, backing metadata/ref, and history snapshot before
            // exporting so corrupt source data fails cleanly without overwriting existing backups.
            validate::validate_staged_database(&snapshot, ValidationSource::BackupExport)?;
            let _ = crate::custom_chords::read_custom_chords(&snapshot)?;
            let songs: usize = snapshot.query_row("SELECT COUNT(*) FROM songs", [], |row| row.get::<_, i64>(0))? as usize;
            assets = backup_assets(&snapshot)?;
            manifest = serde_json::to_vec_pretty(&BackupManifest {
                format: BACKUP_FORMAT.to_owned(),
                version: BACKUP_VERSION,
                songs,
                assets: assets.len(),
                notebook_cards: Some(notebook::read_notebook(&snapshot)?.len()),
                drill_records: Some(drill_progress::read_drill_progress(&snapshot)?.len()),
                real_songs: Some(real_song::list_tracks(&snapshot)?.len()),
            })?;
        }

        let mut database = fs::File::open(snapshot_path)?;
        let db_size = database.metadata()?.len();
        ensure_snapshot_db_size(db_size, MAX_SNAPSHOT_DB_BYTES)?;
        let expanded = assets.iter().try_fold(db_size + manifest.len() as u64, |total, (_, size)| total.checked_add(*size));
        if expanded.is_none_or(|bytes| bytes > MAX_BACKUP_BYTES) || assets.len() + 2 > MAX_ENTRIES {
            return Err("曲库超出整库备份容量。".into());
        }

        let mut zip = ZipWriter::new(output);
        let deflated = SimpleFileOptions::default().compression_method(CompressionMethod::Deflated);
        let stored = SimpleFileOptions::default().compression_method(CompressionMethod::Stored);

        zip.start_file("manifest.json", deflated)?;
        zip.write_all(&manifest)?;

        zip.start_file("stringnote.db", deflated)?;
        copy_bounded_snapshot_db(&mut database, &mut zip, MAX_SNAPSHOT_DB_BYTES)?;

        for (hash, size) in &assets {
            let asset = open_regular_file(&self.assets.join(hash))
                .map_err(|_| format!("备份失败：无法打开伴奏资源 {hash}。"))?;
            if asset.metadata()?.len() != *size {
                return Err(format!("备份失败：伴奏资源 {hash} 的大小不一致。").into());
            }
            zip.start_file(format!("assets/{hash}"), stored)?;
            copy_verified_asset(asset, &mut zip, *size, hash)?;
        }
        let mut writer = zip.finish()?;
        ensure_backup_size(writer.stream_position()?)?;
        Ok(writer)
    }

    pub fn restore_backup(&mut self, bytes: &[u8]) -> Result<BackupSummary> {
        self.restore_backup_with_db_limit(Cursor::new(bytes), MAX_SNAPSHOT_DB_BYTES)
    }

    pub fn restore_backup_from_path(&mut self, path: &Path) -> Result<BackupSummary> {
        self.ensure_writable()?;
        validate_zip_path(path)?;
        self.restore_backup_with_db_limit(open_regular_file(path)?, MAX_SNAPSHOT_DB_BYTES)
    }

    fn restore_backup_with_db_limit(&mut self, mut source: impl Read + Seek, db_limit: u64) -> Result<BackupSummary> {
        self.ensure_writable()?;
        ensure_backup_size(source.seek(SeekFrom::End(0))?)?;
        source.rewind()?;
        let mut archive = ZipArchive::new(source)
            .map_err(|_| "无法读取曲库备份文件，请确认它是有效的 .zip 备份包。")?;
        if archive.len() > MAX_ENTRIES
            || archive
                .decompressed_size()
                .is_none_or(|size| size > u128::from(MAX_BACKUP_BYTES))
        {
            return Err("曲库备份解压后超过 512 MiB 或条目过多。".into());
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
        let (songs, expected_assets) = {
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
            validate::check_sqlite_integrity(&check, ValidationSource::BackupArchive)?;
            if version != "3" {
                let tx = check.transaction()?;
                if version == "1" {
                    tx.execute_batch(crate::history::MIGRATION)?;
                }
                tx.execute_batch(crate::CATEGORY_MIGRATION)?;
                tx.commit()?;
            }
            validate::validate_staged_database(&check, ValidationSource::BackupArchive)?;
            let songs: usize = check
                .query_row("SELECT COUNT(*) FROM songs", [], |row| row.get::<_, i64>(0))?
                as usize;
            (songs, backup_assets(&check)?)
        };
        if (manifest.songs, manifest.assets) != (songs, expected_assets.len()) {
            return Err("曲库备份内容与清单不一致。".into());
        }

        // Older backups have no BPM linkage or notebook tables. Ensure schema tables exist
        // and copy local collections into the staged database before restoring.
        check.execute_batch(crate::history::BPM_SCHEMA)?;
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
        check.execute_batch(crate::query_nav::QUERY_INDEX_SCHEMA)?;
        let backup_songs = real_song::list_tracks(&check)?.len();
        if manifest.real_songs.is_some_and(|count| count != backup_songs) {
            return Err("备份真歌数量与清单不一致。".into());
        }
        let expected_hashes = expected_assets.iter().map(|(hash, _)| hash.clone()).collect::<HashSet<_>>();
        let real_songs = self.merge_local_real_songs(&mut check, &expected_hashes)?;
        // Migrations and merges may expand the DB. Verify the state we would actually
        // publish can still be saved as a future safety snapshot, before writing any assets.
        ensure_snapshot_db_pages(&check, db_limit)?;

        let assets = expected_assets.len();
        let stage = tempfile::tempdir_in(&self.assets)?;
        let mut extracted_assets = Vec::with_capacity(assets);
        for (hash, size) in expected_assets {
            let entry_name = format!("assets/{hash}");
            let entry = archive
                .by_name(&entry_name)
                .map_err(|_| format!("曲库备份缺少伴奏资源 {hash}。"))?;
            if entry.size() != size {
                return Err(format!("曲库备份中的伴奏资源 {hash} 大小不一致。").into());
            }
            let mut staged = NamedTempFile::new_in(stage.path())?;
            copy_verified_asset(entry, &mut staged, size, &hash)?;
            staged.as_file().sync_all()?;
            extracted_assets.push((hash, size, staged));
        }
        drop(archive);

        // Validate the entire ZIP first. Do not write even the first asset if
        // the current library cannot be kept as a restorable safety snapshot.
        self.create_safety_snapshot()?;
        let mut pending = PendingAssets::default();
        for (hash, size, staged) in extracted_assets {
            pending.install(staged, self.assets.join(&hash), stage.path(), &hash, size)?;
        }

        // An incomplete SQLite backup rolls back the destination transaction on drop.
        {
            let restore = Backup::new(&check, &mut self.conn)?;
            if !matches!(restore.step(-1)?, StepResult::Done) {
                return Err("曲库正在使用中，请稍后重试恢复。".into());
            }
        }
        pending.commit();
        let _ = self.conn.pragma_update(None, "journal_mode", "WAL");

        Ok(BackupSummary {
            songs,
            assets,
            notebook_cards: restored_cards.len(),
            drill_records: restored_drill.len(),
            real_songs,
        })
    }
}

fn valid_hash(hash: &str) -> bool {
    hash.len() == 64 && hash.bytes().all(|byte| byte.is_ascii_hexdigit())
}

fn validate_zip_path(path: &Path) -> Result<()> {
    if path.is_absolute()
        && path.extension().and_then(|ext| ext.to_str()).is_some_and(|ext| ext.eq_ignore_ascii_case("zip"))
    {
        return Ok(());
    }
    Err("请选择本机的 .zip 曲库备份文件。".into())
}

fn ensure_backup_size(size: u64) -> Result<()> {
    if !(1..=MAX_BACKUP_BYTES).contains(&size) {
        return Err("请选择 512 MiB 以内的非空曲库备份。".into());
    }
    Ok(())
}

fn open_regular_file(path: &Path) -> io::Result<fs::File> {
    if !fs::symlink_metadata(path)?.is_file() {
        return Err(io::Error::new(io::ErrorKind::InvalidData, "请选择普通文件，不支持目录或符号链接。"));
    }
    let file = fs::File::open(path)?;
    if !file.metadata()?.is_file() {
        return Err(io::Error::new(io::ErrorKind::InvalidData, "无法打开普通文件。"));
    }
    Ok(file)
}

fn backup_assets(db: &Connection) -> Result<Vec<(String, u64)>> {
    let mut stmt = db.prepare("SELECT sha256, size FROM media_assets ORDER BY sha256")?;
    let mut rows = stmt.query([])?;
    let mut assets = Vec::new();
    while let Some(row) = rows.next()? {
        let hash: String = row.get(0)?;
        let size: i64 = row.get(1)?;
        if !valid_hash(&hash) || !(1..=MAX_BACKUP_BYTES as i64).contains(&size) {
            return Err("曲库备份包含非法的音频资源摘要或大小。".into());
        }
        assets.push((hash, size as u64));
    }
    Ok(assets)
}

fn copy_verified_asset(source: impl Read, output: &mut impl Write, bytes: u64, hash: &str) -> Result<()> {
    let mut source = source.take(bytes + 1);
    let mut buffer = [0u8; 64 * 1024];
    let mut hasher = Sha256::new();
    let mut copied = 0u64;
    loop {
        let count = source.read(&mut buffer)?;
        if count == 0 { break; }
        copied += count as u64;
        if copied > bytes { break; }
        output.write_all(&buffer[..count])?;
        hasher.update(&buffer[..count]);
    }
    let digest: String = hasher.finalize().iter().map(|byte| format!("{byte:02x}")).collect();
    if copied != bytes || digest != hash {
        return Err(format!("伴奏资源 {hash} 校验失败。").into());
    }
    Ok(())
}

#[derive(Default)]
struct PendingAssets(Vec<(PathBuf, Option<NamedTempFile>)>);

impl PendingAssets {
    fn install(&mut self, staged: NamedTempFile, target: PathBuf, stage_dir: &Path, hash: &str, size: u64) -> Result<()> {
        let previous = match open_regular_file(&target) {
            Ok(mut existing) => {
                if existing.metadata()?.len() == size && copy_verified_asset(&mut existing, &mut io::sink(), size, hash).is_ok() {
                    return Ok(());
                }
                // Keep a reversible local copy until the SQLite replacement succeeds.
                existing.rewind()?;
                let mut previous = NamedTempFile::new_in(stage_dir)?;
                if io::copy(&mut existing.take(MAX_BACKUP_BYTES + 1), &mut previous)? > MAX_BACKUP_BYTES {
                    return Err("原有伴奏过大，无法在替换前保留回退副本。".into());
                }
                previous.as_file().sync_all()?;
                Some(previous)
            }
            Err(error) if error.kind() == io::ErrorKind::NotFound => None,
            Err(error) => return Err(error.into()),
        };
        staged.persist(&target).map_err(|error| error.error)?;
        self.0.push((target, previous));
        Ok(())
    }

    fn commit(&mut self) { self.0.clear(); }
}

impl Drop for PendingAssets {
    fn drop(&mut self) {
        for (target, previous) in self.0.drain(..).rev() {
            if let Some(previous) = previous {
                let _ = previous.persist(target);
            } else {
                let _ = fs::remove_file(target);
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use stringnote_score::{BackingMetadata, PracticePack, Score};

    fn pack(audio: &[u8]) -> PracticePack {
        PracticePack {
            score: Score::new_lyric_score(),
            backing: Some(BackingMetadata::default()),
            audio: Some(audio.to_vec()),
        }
    }

    #[test]
    fn desktop_file_export_omits_unreferenced_audio_and_replaces_only_after_full_validation() {
        let source_dir = tempfile::tempdir().unwrap();
        let mut source = Library::open(source_dir.path()).unwrap();
        let old = source.import(pack(b"RIFF\0\0\0\0WAVEhistoric")).unwrap();
        let old_path = old.audio_path.unwrap();
        let historical = source.create_manual_snapshot().unwrap();
        source.delete_score(&old.id, old.revision).unwrap();
        let current_audio = b"RIFF\0\0\0\0WAVEcurrent";
        let current = source.import(pack(current_audio)).unwrap();
        let current_path = current.audio_path.unwrap();

        let destination = tempfile::tempdir().unwrap();
        let file = destination.path().join("backup.ZIP");
        fs::write(&file, b"prior backup").unwrap();
        let library_file = source_dir.path().join("do-not-touch.zip");
        fs::write(&library_file, b"protected").unwrap();
        assert!(source.export_backup_to_path(&library_file).is_err());
        assert_eq!(fs::read(&library_file).unwrap(), b"protected");

        fs::write(&current_path, b"corrupt").unwrap();
        assert!(source.export_backup_to_path(&file).is_err());
        assert_eq!(fs::read(&file).unwrap(), b"prior backup");
        assert_eq!(fs::read_dir(destination.path()).unwrap().count(), 1);
        fs::write(&current_path, current_audio).unwrap();
        source.export_backup_to_path(&file).unwrap();
        let bytes = fs::read(&file).unwrap();
        assert!(bytes.starts_with(b"PK"));
        assert_eq!(fs::read(&old_path).unwrap(), b"RIFF\0\0\0\0WAVEhistoric");
        assert!(source.list_snapshots().unwrap().iter().any(|item| item.id == historical.id));

        let restored_dir = tempfile::tempdir().unwrap();
        let mut restored = Library::open(restored_dir.path()).unwrap();
        let summary = restored.restore_backup_from_path(&file).unwrap();
        assert_eq!((summary.songs, summary.assets), (1, 1));
        assert_eq!(restored.load(&current.id).unwrap().pack.audio.unwrap(), current_audio);
        assert_eq!(fs::read(&file).unwrap(), bytes);
    }

    #[test]
    fn corrupt_file_restore_never_installs_assets_or_changes_existing_scores() {
        let source_dir = tempfile::tempdir().unwrap();
        let mut source = Library::open(source_dir.path()).unwrap();
        for audio in [b"RIFF\0\0\0\0WAVEfirst".as_slice(), b"RIFF\0\0\0\0WAVEsecond"] {
            source.import(pack(audio)).unwrap();
        }
        let original_zip = source.export_backup().unwrap();
        let mut archive = ZipArchive::new(Cursor::new(original_zip)).unwrap();
        let backup_dir = tempfile::tempdir().unwrap();
        let file = backup_dir.path().join("bad.zip");
        let mut spoiled = ZipWriter::new(fs::File::create(&file).unwrap());
        let entries = archive.len();
        for index in 0..entries {
            let mut entry = archive.by_index(index).unwrap();
            let mut data = Vec::new();
            entry.read_to_end(&mut data).unwrap();
            if index + 1 == entries {
                *data.last_mut().unwrap() ^= 1;
            }
            spoiled.start_file(entry.name().unwrap().into_owned(), SimpleFileOptions::default()).unwrap();
            spoiled.write_all(&data).unwrap();
        }
        spoiled.finish().unwrap().sync_all().unwrap();
        let bytes = fs::read(&file).unwrap();

        let dir = tempfile::tempdir().unwrap();
        let mut target = Library::open(dir.path()).unwrap();
        let existing = target.import(PracticePack { score: Score::new_lyric_score(), backing: None, audio: None }).unwrap();
        let error = target.restore_backup_from_path(&file).unwrap_err();
        assert!(error.to_string().contains("校验失败"), "{error}");
        assert_eq!(target.song_count().unwrap(), 1);
        assert!(target.load(&existing.id).is_ok());
        assert!(target.list_snapshots().unwrap().is_empty());
        assert_eq!(fs::read_dir(&target.assets).unwrap().count(), 0);
        assert_eq!(fs::read(file).unwrap(), bytes);
    }

    #[test]
    fn failed_install_rolls_back_new_and_replaced_assets() {
        let directory = tempfile::tempdir().unwrap();
        let stage = tempfile::tempdir_in(directory.path()).unwrap();
        let new_path = directory.path().join("new");
        let replace_path = directory.path().join("previous");
        fs::write(&replace_path, b"").unwrap();
        let failure = directory.path().join("directory-instead-of-file");
        fs::create_dir(&failure).unwrap();
        let restored = b"hello";
        let hash = crate::hex_digest(restored);
        {
            let mut pending = PendingAssets::default();
            let staged = || {
                let mut file = NamedTempFile::new_in(stage.path()).unwrap();
                file.write_all(restored).unwrap();
                file
            };
            pending.install(staged(), new_path.clone(), stage.path(), &hash, restored.len() as u64).unwrap();
            pending.install(staged(), replace_path.clone(), stage.path(), &hash, restored.len() as u64).unwrap();
            assert_eq!(fs::read(&replace_path).unwrap(), restored);
            assert!(pending.install(staged(), failure, stage.path(), &hash, restored.len() as u64).is_err());
        }
        assert!(!new_path.exists());
        assert!(fs::read(replace_path).unwrap().is_empty());
    }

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
            let error = target.restore_backup_with_db_limit(Cursor::new(&backup), limit).unwrap_err();
            assert!(error.to_string().contains("安全快照上限"), "{error}");
            assert!(target.load(&existing.id).is_ok());
            assert_eq!(target.theory_notebook().unwrap()[0].id, "local");
            assert!(target.list_snapshots().unwrap().is_empty());
            assert_eq!(fs::read_dir(&target.assets).unwrap().count(), 0);
        }
        let restored = target.restore_backup(&backup).unwrap();
        assert_eq!(restored.notebook_cards, 2);
        assert_eq!(restored.assets, 1);
        assert!(target.create_manual_snapshot().is_ok());
    }
}
