use flate2::{Compression, write::ZlibEncoder};
use rusqlite::{Connection, TransactionBehavior, params};
use sha2::{Digest, Sha256};
use std::{
    collections::BTreeMap,
    fs,
    io::{Cursor, Read, Write},
    path::Path,
};
use stringnote_library::{
    DrillProgress, HistoryAction, Library, LibraryCustomChord, NotebookCard, RealSongSettings,
};
use stringnote_score::{
    BackingMetadata, PracticePack, Score, ScoreHeaderEdit, decode_json, decode_legacy_share_v1,
    decode_legacy_share_v2, decode_score_file,
};
use zip::{CompressionMethod, ZipArchive, ZipWriter, write::SimpleFileOptions};

fn sha256_hex(bytes: &[u8]) -> String {
    Sha256::digest(bytes)
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect()
}

fn make_pcm_wav(marker: i16) -> Vec<u8> {
    let sample_rate = 16_000u32;
    let frames = 1_600u32;
    let data_bytes = frames * 2;
    let mut wav = Vec::with_capacity(44 + data_bytes as usize);
    wav.extend_from_slice(b"RIFF");
    wav.extend_from_slice(&(36 + data_bytes).to_le_bytes());
    wav.extend_from_slice(b"WAVE");
    wav.extend_from_slice(b"fmt ");
    wav.extend_from_slice(&16u32.to_le_bytes());
    wav.extend_from_slice(&1u16.to_le_bytes());
    wav.extend_from_slice(&1u16.to_le_bytes());
    wav.extend_from_slice(&sample_rate.to_le_bytes());
    wav.extend_from_slice(&(sample_rate * 2).to_le_bytes());
    wav.extend_from_slice(&2u16.to_le_bytes());
    wav.extend_from_slice(&16u16.to_le_bytes());
    wav.extend_from_slice(b"data");
    wav.extend_from_slice(&data_bytes.to_le_bytes());
    for i in 0..frames {
        let sample = if i % 2 == 0 { marker } else { -marker };
        wav.extend_from_slice(&sample.to_le_bytes());
    }
    wav
}

fn make_score(title: &str, lyric: &str, bpm: Option<u16>) -> Score {
    let mut obj = serde_json::json!({
        "Title": title,
        "Artist": "隔离测试歌手",
        "Category": "弹唱",
        "Lines": [{
            "Text": lyric,
            "Chords": [{ "Name": "Am", "Position": 0 }]
        }]
    });
    if let Some(bpm) = bpm {
        obj["Bpm"] = bpm.into();
    }
    decode_json(obj.to_string().as_bytes()).expect("valid synthetic score")
}

fn brotli_uncompressed(payload: &[u8]) -> Vec<u8> {
    assert!(!payload.is_empty() && payload.len() <= 65_536);
    let mlen = (payload.len() - 1) as u32;
    // WBITS=16 (0), ISLAST=0 (0), MNIBBLES=4 (00), MLEN-1 (16 bits), ISUNCOMPRESSED=1 (1), pad (000)
    let header = (mlen << 4) | (1u32 << 20);
    let mut out = Vec::with_capacity(payload.len() + 4);
    out.push(header as u8);
    out.push((header >> 8) as u8);
    out.push((header >> 16) as u8);
    out.extend_from_slice(payload);
    out.push(0x03); // ISLAST=1, ISLASTEMPTY=1
    out
}

fn crc32_ieee(bytes: &[u8]) -> u32 {
    let mut crc = 0xffff_ffffu32;
    for &byte in bytes {
        crc ^= u32::from(byte);
        for _ in 0..8 {
            let mask = (crc & 1).wrapping_neg();
            crc = (crc >> 1) ^ (0xedb8_8320 & mask);
        }
    }
    !crc
}

fn directory_manifest(root: &Path) -> BTreeMap<String, String> {
    fn walk(base: &Path, dir: &Path, out: &mut BTreeMap<String, String>) {
        for entry in fs::read_dir(dir).expect("read dir") {
            let entry = entry.expect("dir entry");
            let path = entry.path();
            let rel = path
                .strip_prefix(base)
                .unwrap()
                .to_string_lossy()
                .replace('\\', "/");
            let meta = fs::symlink_metadata(&path).expect("metadata");
            if meta.is_dir() {
                out.insert(format!("{rel}/"), "DIR".into());
                walk(base, &path, out);
            } else {
                out.insert(rel, sha256_hex(&fs::read(&path).expect("read file")));
            }
        }
    }
    let mut map = BTreeMap::new();
    walk(root, root, &mut map);
    map
}

fn inject_trigger(db_path: &Path, sql: &str) {
    let conn = Connection::open(db_path).expect("open raw db");
    conn.execute_batch(sql).expect("install fault trigger");
}

fn drop_trigger(db_path: &Path, name: &str) {
    let conn = Connection::open(db_path).expect("open raw db");
    conn.execute_batch(&format!("DROP TRIGGER IF EXISTS {name};"))
        .expect("drop fault trigger");
}

fn rewrite_backup_db(zip_bytes: &[u8], mutate: impl Fn(&mut Connection)) -> Vec<u8> {
    let stage = tempfile::tempdir().unwrap();
    let db_path = stage.path().join("stringnote.db");
    let mut archive = ZipArchive::new(Cursor::new(zip_bytes)).unwrap();
    let mut out = ZipWriter::new(Cursor::new(Vec::new()));
    let deflated = SimpleFileOptions::default().compression_method(CompressionMethod::Deflated);
    let stored = SimpleFileOptions::default().compression_method(CompressionMethod::Stored);
    for i in 0..archive.len() {
        let mut entry = archive.by_index(i).unwrap();
        let name = entry.name().unwrap().into_owned();
        let mut data = Vec::new();
        entry.read_to_end(&mut data).unwrap();
        if name == "stringnote.db" {
            fs::write(&db_path, &data).unwrap();
            let mut conn = Connection::open(&db_path).unwrap();
            mutate(&mut conn);
            conn.close().map_err(|(_, e)| e).unwrap();
            let modified = fs::read(&db_path).unwrap();
            out.start_file(&name, deflated).unwrap();
            out.write_all(&modified).unwrap();
        } else {
            let opts = if name.starts_with("assets/") {
                stored
            } else {
                deflated
            };
            out.start_file(&name, opts).unwrap();
            out.write_all(&data).unwrap();
        }
    }
    out.finish().unwrap().into_inner()
}

#[test]
fn fault_injection_in_content_history_fts_and_bpm_leaves_zero_partial_state_on_reopen() {
    let temp = tempfile::tempdir().unwrap();
    let db_path = temp.path().join("stringnote.db");
    let shared_wav = make_pcm_wav(9_000);
    let shared_hash = sha256_hex(&shared_wav);

    let (song_a_id, song_b_id, rev_a, rev_b) = {
        let mut lib = Library::open(temp.path()).unwrap();
        let a = lib
            .import(PracticePack {
                score: make_score("星河漫步", "星河之下原初歌词", Some(84)),
                audio: Some(shared_wav.clone()),
                backing: Some(BackingMetadata {
                    base_bpm: 84,
                    ..BackingMetadata::default()
                }),
            })
            .unwrap();
        let b = lib
            .import(PracticePack {
                score: make_score("海岸线", "海岸共享伴奏歌词", Some(84)),
                audio: Some(shared_wav.clone()),
                backing: Some(BackingMetadata {
                    base_bpm: 84,
                    ..BackingMetadata::default()
                }),
            })
            .unwrap();
        let edited = lib
            .edit(&a.id, a.revision, |s| {
                s.lines[0].edit_text("星河之下第一版修订");
                Ok(())
            })
            .unwrap();
        (a.id, b.id, edited.revision, b.revision)
    };

    let assert_intact_on_reopen = || {
        let lib = Library::open(temp.path()).unwrap();
        assert_eq!(lib.song_count().unwrap(), 2);
        let a = lib.load(&song_a_id).unwrap();
        let b = lib.load(&song_b_id).unwrap();
        assert_eq!(a.revision, rev_a);
        assert_eq!(a.history.step, 1);
        assert!(a.history.can_undo);
        assert!(!a.history.can_redo);
        assert_eq!(a.pack.score.lines[0].text, "星河之下第一版修订");
        assert_eq!(a.pack.score.bpm(), Some(84));
        assert_eq!(a.pack.backing.as_ref().unwrap().base_bpm, 84);
        assert_eq!(sha256_hex(a.pack.audio.as_ref().unwrap()), shared_hash);
        assert_eq!(b.revision, rev_b);
        assert_eq!(sha256_hex(b.pack.audio.as_ref().unwrap()), shared_hash);

        // Both trigram FTS (>= 3 chars) and substring search agree with live content.
        let hit_old = lib.search("第一版修订").unwrap();
        assert_eq!(hit_old.len(), 1);
        assert_eq!(hit_old[0].id, song_a_id);
        assert!(lib.search("故障注入新词").unwrap().is_empty());
        let hit_b = lib.search("共享伴奏").unwrap();
        assert_eq!(hit_b.len(), 1);
        assert_eq!(hit_b[0].id, song_b_id);
    };

    // 1. Content write failure (songs UPDATE aborts after song_history INSERT already ran).
    inject_trigger(
        &db_path,
        "CREATE TRIGGER fault_songs_update BEFORE UPDATE ON songs
         BEGIN SELECT RAISE(ABORT, 'injected content write failure'); END;",
    );
    {
        let mut lib = Library::open(temp.path()).unwrap();
        assert!(
            lib.edit(&song_a_id, rev_a, |s| {
                s.lines[0].edit_text("故障注入新词内容");
                Ok(())
            })
            .is_err()
        );
    }
    drop_trigger(&db_path, "fault_songs_update");
    assert_intact_on_reopen();

    // 2. History snapshot write failure (song_history INSERT aborts).
    inject_trigger(
        &db_path,
        "CREATE TRIGGER fault_history_insert BEFORE INSERT ON song_history
         BEGIN SELECT RAISE(ABORT, 'injected history snapshot failure'); END;",
    );
    {
        let mut lib = Library::open(temp.path()).unwrap();
        assert!(
            lib.edit(&song_a_id, rev_a, |s| {
                s.lines[0].edit_text("故障注入新词历史");
                Ok(())
            })
            .is_err()
        );
    }
    drop_trigger(&db_path, "fault_history_insert");
    assert_intact_on_reopen();

    // 3. FTS index write failure (fires inside songs_update AFTER songs & song_history wrote).
    inject_trigger(
        &db_path,
        "CREATE TRIGGER fault_fts_write BEFORE INSERT ON songs_fts_data
         BEGIN SELECT RAISE(ABORT, 'injected FTS write failure'); END;",
    );
    {
        let mut lib = Library::open(temp.path()).unwrap();
        assert!(
            lib.edit(&song_a_id, rev_a, |s| {
                s.lines[0].edit_text("故障注入新词索引");
                Ok(())
            })
            .is_err()
        );
        // Deleting a song must also roll back cleanly when FTS delete fails.
        assert!(lib.delete_score(&song_b_id, rev_b).is_err());
    }
    drop_trigger(&db_path, "fault_fts_write");
    assert_intact_on_reopen();

    // 4. history_bpm write failure during BPM header edit (songs & song_history already wrote).
    inject_trigger(
        &db_path,
        "CREATE TRIGGER fault_bpm_insert BEFORE INSERT ON history_bpm
         BEGIN SELECT RAISE(ABORT, 'injected history_bpm failure'); END;",
    );
    {
        let mut lib = Library::open(temp.path()).unwrap();
        assert!(
            lib.edit_header(&song_a_id, rev_a, ScoreHeaderEdit::Bpm { value: 108 })
                .is_err()
        );
    }
    drop_trigger(&db_path, "fault_bpm_insert");
    assert_intact_on_reopen();
}

#[test]
fn fault_injection_in_media_copy_rolls_back_db_and_never_deletes_shared_audio() {
    let temp = tempfile::tempdir().unwrap();
    let db_path = temp.path().join("stringnote.db");
    let shared_wav = make_pcm_wav(4_500);
    let shared_hash = sha256_hex(&shared_wav);
    let brand_new_wav = make_pcm_wav(11_500);
    let brand_new_hash = sha256_hex(&brand_new_wav);
    let obstructed_wav = make_pcm_wav(15_500);
    let obstructed_hash = sha256_hex(&obstructed_wav);

    let (existing_id, existing_rev) = {
        let mut lib = Library::open(temp.path()).unwrap();
        let entry = lib
            .import(PracticePack {
                score: make_score("共享原曲", "保留的共享音频", Some(90)),
                audio: Some(shared_wav.clone()),
                backing: Some(BackingMetadata::default()),
            })
            .unwrap();
        (entry.id, entry.revision)
    };

    // 1. Media copy obstructed by a directory at assets/<obstructed_hash>.
    let obstructed_path = temp.path().join("assets").join(&obstructed_hash);
    fs::create_dir(&obstructed_path).unwrap();
    {
        let mut lib = Library::open(temp.path()).unwrap();
        assert!(
            lib.import(PracticePack {
                score: make_score("受阻曲", "不应写入", None),
                audio: Some(obstructed_wav.clone()),
                backing: Some(BackingMetadata::default()),
            })
            .is_err()
        );
        assert!(
            lib.attach_backing(&existing_id, existing_rev, "blocked.wav", obstructed_wav.clone())
                .is_err()
        );
    }
    fs::remove_dir(&obstructed_path).unwrap();

    // 2. DB failure AFTER store_audio created a brand-new asset must roll back BOTH DB and new file.
    inject_trigger(
        &db_path,
        "CREATE TRIGGER fault_song_insert BEFORE INSERT ON songs
         BEGIN SELECT RAISE(ABORT, 'injected song insert failure'); END;",
    );
    {
        let mut lib = Library::open(temp.path()).unwrap();
        assert!(
            lib.import(PracticePack {
                score: make_score("新建失败曲", "新音频应清理", None),
                audio: Some(brand_new_wav.clone()),
                backing: Some(BackingMetadata::default()),
            })
            .is_err()
        );
        // Same failure reusing existing shared audio MUST NOT delete the shared asset!
        assert!(
            lib.import(PracticePack {
                score: make_score("复用失败曲", "共享音频不可删", None),
                audio: Some(shared_wav.clone()),
                backing: Some(BackingMetadata::default()),
            })
            .is_err()
        );
    }
    drop_trigger(&db_path, "fault_song_insert");

    // Reopen and verify zero half records, zero orphan new file, and shared asset untouched.
    let lib = Library::open(temp.path()).unwrap();
    assert_eq!(lib.song_count().unwrap(), 1);
    assert!(!temp.path().join("assets").join(&brand_new_hash).exists());
    let shared_path = temp.path().join("assets").join(&shared_hash);
    assert_eq!(sha256_hex(&fs::read(&shared_path).unwrap()), shared_hash);
    let loaded = lib.load(&existing_id).unwrap();
    assert_eq!(loaded.revision, existing_rev);
    assert_eq!(loaded.pack.audio.as_deref(), Some(shared_wav.as_slice()));

    // 3. Corrupted existing asset on disk must be rejected without silently overwriting it.
    let original_bytes = fs::read(&shared_path).unwrap();
    let mut damaged = original_bytes.clone();
    *damaged.last_mut().unwrap() ^= 0xff;
    fs::write(&shared_path, &damaged).unwrap();
    {
        let mut lib = Library::open(temp.path()).unwrap();
        let err = lib
            .import(PracticePack {
                score: make_score("损坏冲突曲", "不应覆写", None),
                audio: Some(shared_wav.clone()),
                backing: Some(BackingMetadata::default()),
            })
            .err()
            .expect("corrupted existing asset must fail");
        assert!(err.to_string().contains("已损坏"), "{err}");
    }
    assert_eq!(fs::read(&shared_path).unwrap(), damaged);
    fs::write(&shared_path, &original_bytes).unwrap();
    let lib = Library::open(temp.path()).unwrap();
    assert_eq!(lib.song_count().unwrap(), 1);
}

#[test]
fn fault_injection_in_backup_and_snapshot_replacement_preserves_original_library() {
    let source_dir = tempfile::tempdir().unwrap();
    let target_dir = tempfile::tempdir().unwrap();
    let ext_dir = tempfile::tempdir().unwrap();

    let backup_wav = make_pcm_wav(12_345);
    let backup_hash = sha256_hex(&backup_wav);
    let local_wav = make_pcm_wav(5_432);
    let local_hash = sha256_hex(&local_wav);

    let valid_backup = {
        let mut source = Library::open(source_dir.path()).unwrap();
        source
            .import(PracticePack {
                score: make_score("备份源曲", "备份里的歌词内容", Some(100)),
                audio: Some(backup_wav.clone()),
                backing: Some(BackingMetadata::default()),
            })
            .unwrap();
        source.export_backup().unwrap()
    };

    let (local_id, local_rev) = {
        let mut target = Library::open(target_dir.path()).unwrap();
        let entry = target
            .import(PracticePack {
                score: make_score("本地原曲", "绝不能丢失的原曲歌词", Some(76)),
                audio: Some(local_wav.clone()),
                backing: Some(BackingMetadata::default()),
            })
            .unwrap();
        let edited = target
            .edit(&entry.id, entry.revision, |s| {
                s.lines[0].edit_text("绝不能丢失的原曲二版");
                Ok(())
            })
            .unwrap();
        (entry.id, edited.revision)
    };

    let assert_target_intact = |expected_snapshots: usize| {
        let lib = Library::open(target_dir.path()).unwrap();
        assert_eq!(lib.song_count().unwrap(), 1);
        let entry = lib.load(&local_id).unwrap();
        assert_eq!(entry.revision, local_rev);
        assert_eq!(entry.history.step, 1);
        assert_eq!(entry.pack.score.lines[0].text, "绝不能丢失的原曲二版");
        assert_eq!(sha256_hex(entry.pack.audio.as_ref().unwrap()), local_hash);
        assert_eq!(lib.search("原曲二版").unwrap().len(), 1);
        assert!(lib.search("备份里的歌词").unwrap().is_empty());
        assert!(!target_dir.path().join("assets").join(&backup_hash).exists());
        assert_eq!(lib.list_snapshots().unwrap().len(), expected_snapshots);
    };

    // 1. Corrupt backups (truncated ZIP, corrupt SQLite DB, FK-broken DB).
    {
        let mut target = Library::open(target_dir.path()).unwrap();
        assert!(target.restore_backup(&valid_backup[..valid_backup.len() / 2]).is_err());

        let bad_fk_zip = rewrite_backup_db(&valid_backup, |conn| {
            conn.pragma_update(None, "foreign_keys", false).unwrap();
            conn.execute(
                "UPDATE songs SET audio_sha256 = '0000000000000000000000000000000000000000000000000000000000000000'",
                [],
            )
            .unwrap();
        });
        assert!(target.restore_backup(&bad_fk_zip).is_err());

        let corrupt_db_zip = {
            let mut out = ZipWriter::new(Cursor::new(Vec::new()));
            let opts = SimpleFileOptions::default();
            out.start_file("manifest.json", opts).unwrap();
            out.write_all(
                br#"{"format":"stringnote-library-backup","version":1,"songs":1,"assets":0}"#,
            )
            .unwrap();
            out.start_file("stringnote.db", opts).unwrap();
            out.write_all(b"not a valid sqlite database").unwrap();
            out.finish().unwrap().into_inner()
        };
        assert!(target.restore_backup(&corrupt_db_zip).is_err());
    }
    assert_target_intact(0);

    // 2. Safety snapshot failure (obstruct snapshots/ with a regular file before restore).
    let snapshots_path = target_dir.path().join("snapshots");
    let _ = fs::remove_dir(&snapshots_path);
    fs::write(&snapshots_path, b"obstruct snapshots dir").unwrap();
    {
        let mut target = Library::open(target_dir.path()).unwrap();
        let err = target.restore_backup(&valid_backup).unwrap_err();
        assert!(err.to_string().contains("安全快照"), "{err}");
    }
    fs::remove_file(&snapshots_path).unwrap();
    assert_target_intact(0);

    // 3. SQLite replacement failure AFTER PendingAssets::install:
    // Hold an active write transaction on a second connection so create_safety_snapshot
    // succeeds, PendingAssets installs backup_hash, and Backup::step(-1) fails with BUSY/Locked.
    {
        let mut target = Library::open(target_dir.path()).unwrap();
        let mut blocker = Connection::open(target_dir.path().join("stringnote.db")).unwrap();
        let tx = blocker
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .unwrap();
        let err = target.restore_backup(&valid_backup).unwrap_err();
        assert!(
            !err.to_string().is_empty(),
            "locked destination db must abort restore"
        );
        tx.rollback().unwrap();
    }
    // PendingAssets::drop must have removed backup_hash, and original DB stays intact!
    assert_target_intact(1);

    // 4. Corrupt snapshot file & missing asset referenced by snapshot must not damage live DB.
    let valid_snapshot = {
        let target = Library::open(target_dir.path()).unwrap();
        target.create_manual_snapshot().unwrap()
    };
    let snap_file = target_dir.path().join("snapshots").join(&valid_snapshot.id);
    let saved_snap_bytes = fs::read(&snap_file).unwrap();
    fs::write(&snap_file, &saved_snap_bytes[..saved_snap_bytes.len() / 3]).unwrap();
    {
        let mut target = Library::open(target_dir.path()).unwrap();
        assert!(target.restore_snapshot(&valid_snapshot.id).is_err());
    }
    fs::write(&snap_file, &saved_snap_bytes).unwrap();
    assert_target_intact(2);

    // 5. Failed export_backup_to_path (missing asset) must never clobber an existing backup file.
    let existing_backup_file = ext_dir.path().join("keep-existing.zip");
    fs::write(&existing_backup_file, b"previous verified backup").unwrap();
    let local_asset = target_dir.path().join("assets").join(&local_hash);
    let saved_audio = fs::read(&local_asset).unwrap();
    fs::remove_file(&local_asset).unwrap();
    {
        let target = Library::open(target_dir.path()).unwrap();
        assert!(target.export_backup_to_path(&existing_backup_file).is_err());
    }
    assert_eq!(
        fs::read(&existing_backup_file).unwrap(),
        b"previous verified backup"
    );
    fs::write(&local_asset, &saved_audio).unwrap();
    assert_target_intact(2);
}

#[test]
fn legacy_formats_and_pre_history_bpm_restore_never_guess_manual_bpm() {
    // 1. Pre-history_bpm v3 backup ZIP & snapshot restore must create history_bpm immediately
    //    AND never guess/overwrite backing BPM when history_bpm lacks a transition record.
    let src = tempfile::tempdir().unwrap();
    let dst = tempfile::tempdir().unwrap();
    let wav = make_pcm_wav(6_600);

    let (manual_id, matched_id, synced_id) = {
        let mut lib = Library::open(src.path()).unwrap();
        let a = lib
            .import(PracticePack {
                score: make_score("手动校准曲", "手动校准原速不覆盖", Some(80)),
                audio: Some(wav.clone()),
                backing: Some(BackingMetadata {
                    base_bpm: 104,
                    ..BackingMetadata::default()
                }),
            })
            .unwrap();
        lib.edit_header(&a.id, a.revision, ScoreHeaderEdit::Bpm { value: 96 })
            .unwrap();

        let b = lib
            .import(PracticePack {
                score: make_score("同速无记录曲", "无联动历史不推测", Some(80)),
                audio: Some(wav.clone()),
                backing: Some(BackingMetadata {
                    base_bpm: 80,
                    ..BackingMetadata::default()
                }),
            })
            .unwrap();
        lib.edit_header(&b.id, b.revision, ScoreHeaderEdit::Bpm { value: 96 })
            .unwrap();

        let c = lib
            .import(PracticePack {
                score: make_score("恢复后联动曲", "恢复后同会话联动", Some(88)),
                audio: Some(wav.clone()),
                backing: Some(BackingMetadata {
                    base_bpm: 88,
                    ..BackingMetadata::default()
                }),
            })
            .unwrap();
        (a.id, b.id, c.id)
    };

    let pre_bpm_zip = {
        let lib = Library::open(src.path()).unwrap();
        let raw_zip = lib.export_backup().unwrap();
        rewrite_backup_db(&raw_zip, |conn| {
            conn.execute_batch("DROP TABLE history_bpm;").unwrap();
        })
    };

    // Restore pre-history_bpm ZIP and test IMMEDIATELY in the same session (no reopen!).
    {
        let mut target = Library::open(dst.path()).unwrap();
        target.restore_backup(&pre_bpm_zip).unwrap();

        // Song A (manual calibrated 104): undo restores score BPM 96 -> 80, leaves backing 104!
        let a_loaded = target.load(&manual_id).unwrap();
        let (a_undone, a_backing) = target
            .move_history_with_backing(&manual_id, a_loaded.revision, HistoryAction::Undo)
            .unwrap();
        assert_eq!(a_undone.score.bpm(), Some(80));
        assert_eq!(a_backing.unwrap().base_bpm, 104);

        // Song B (backing 96 happened to match score 96, but NO history_bpm row existed):
        // Undo MUST NOT guess/overwrite backing BPM back to 80!
        let b_loaded = target.load(&matched_id).unwrap();
        assert_eq!(b_loaded.pack.backing.as_ref().unwrap().base_bpm, 96);
        let (b_undone, b_backing) = target
            .move_history_with_backing(&matched_id, b_loaded.revision, HistoryAction::Undo)
            .unwrap();
        assert_eq!(b_undone.score.bpm(), Some(80));
        assert_eq!(b_backing.unwrap().base_bpm, 96);

        // Song C: immediate post-restore synced BPM edit & undo in the SAME session MUST work!
        let c_loaded = target.load(&synced_id).unwrap();
        let (c_edited, c_backing_after) = target
            .edit_header(&synced_id, c_loaded.revision, ScoreHeaderEdit::Bpm { value: 112 })
            .unwrap();
        assert_eq!(c_backing_after.unwrap().base_bpm, 112);
        let (c_undone, c_backing_restored) = target
            .move_history_with_backing(&synced_id, c_edited.revision, HistoryAction::Undo)
            .unwrap();
        assert_eq!(c_undone.score.bpm(), Some(88));
        assert_eq!(c_backing_restored.unwrap().base_bpm, 88);
    }

    // Also test restoring a pre-history_bpm local snapshot directly in the same session!
    {
        let mut target = Library::open(dst.path()).unwrap();
        let snap = target.create_manual_snapshot().unwrap();
        let snap_path = dst.path().join("snapshots").join(&snap.id);
        {
            let conn = Connection::open(&snap_path).unwrap();
            conn.execute_batch("DROP TABLE history_bpm;").unwrap();
        }
        target.restore_snapshot(&snap.id).unwrap();
        let c_loaded = target.load(&synced_id).unwrap();
        let (c_edited, c_backing) = target
            .edit_header(&synced_id, c_loaded.revision, ScoreHeaderEdit::Bpm { value: 120 })
            .unwrap();
        assert_eq!(c_backing.unwrap().base_bpm, 120);
        let (_, c_restored) = target
            .move_history_with_backing(&synced_id, c_edited.revision, HistoryAction::Undo)
            .unwrap();
        assert_eq!(c_restored.unwrap().base_bpm, 88);
    }

    // 2. Schema v1 & v2 backup ZIP restore upgrades cleanly and enables immediate BPM edits.
    {
        let v1_dir = tempfile::tempdir().unwrap();
        let v1_db_path = v1_dir.path().join("stringnote.db");
        {
            let conn = Connection::open(&v1_db_path).unwrap();
            conn.execute_batch(
                "CREATE TABLE schema_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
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
                 END;",
            )
            .unwrap();
            let score_json = serde_json::to_string(&make_score("旧版V1曲谱", "V1兼容歌词", Some(92))).unwrap();
            conn.execute(
                "INSERT INTO songs(id, revision, title, artist, category, search_text, content_json)
                 VALUES ('v1song00000000000000000000000001', 7, '旧版V1曲谱', '隔离测试歌手', '弹唱', '旧版V1曲谱 V1兼容歌词', ?1)",
                [score_json],
            )
            .unwrap();
        }
        let mut zip_writer = ZipWriter::new(Cursor::new(Vec::new()));
        let opts = SimpleFileOptions::default().compression_method(CompressionMethod::Deflated);
        zip_writer.start_file("manifest.json", opts).unwrap();
        zip_writer
            .write_all(br#"{"format":"stringnote-library-backup","version":1,"songs":1,"assets":0}"#)
            .unwrap();
        zip_writer.start_file("stringnote.db", opts).unwrap();
        zip_writer.write_all(&fs::read(&v1_db_path).unwrap()).unwrap();
        let v1_zip = zip_writer.finish().unwrap().into_inner();

        let v1_target = tempfile::tempdir().unwrap();
        let mut lib = Library::open(v1_target.path()).unwrap();
        let summary = lib.restore_backup(&v1_zip).unwrap();
        assert_eq!(summary.songs, 1);
        let entry = lib.load("v1song00000000000000000000000001").unwrap();
        assert_eq!(entry.revision, 7);
        let (edited, _) = lib
            .edit_header(&entry.id, entry.revision, ScoreHeaderEdit::Bpm { value: 100 })
            .unwrap();
        assert_eq!(edited.revision, 8);
        assert_eq!(edited.score.bpm(), Some(100));
    }

    // 3. Legacy share v1, legacy share v2, .xianpu.json, and .xianpu.zip import & reopen roundtrip.
    {
        let compat_dir = tempfile::tempdir().unwrap();
        let mut lib = Library::open(compat_dir.path()).unwrap();

        // Legacy share v1 (brotli-compressed score JSON)
        let v1_json = r#"{"Title":"旧口令V1","Lines":[{"Text":"窗外月光","Chords":[{"Name":"Em","Position":0}]}]}"#.as_bytes();
        let v1_score = decode_legacy_share_v1(&brotli_uncompressed(v1_json)).unwrap();
        let v1_entry = lib
            .import(PracticePack {
                score: v1_score,
                audio: None,
                backing: None,
            })
            .unwrap();

        // Legacy share v2 (XP\x05 envelope + brotli + CRC32)
        let raw_v2 = vec![
            0, 1, b'V', 0, 1, b'C', 0, 1, 0, 4, b'l', b'i', b'n', b'e', 0, 0, 0, 0, 1, 1, b'G', 1,
            0, 0, 0,
        ];
        let mut env = b"XP\x05".to_vec();
        env.extend_from_slice(&brotli_uncompressed(&raw_v2));
        env.extend_from_slice(&crc32_ieee(&env).to_be_bytes());
        let v2_score = decode_legacy_share_v2(&env).unwrap();
        let v2_entry = lib
            .import(PracticePack {
                score: v2_score,
                audio: None,
                backing: None,
            })
            .unwrap();

        // .xianpu.json single file
        let json_score = decode_score_file(
            r#"{"Title":"单曲JSON","Lines":[{"Text":"晴空万里","Chords":[{"Name":"C","Position":0,"BeforeChar":true}]}]}"#.as_bytes(),
        )
        .unwrap();
        let json_entry = lib
            .import(PracticePack {
                score: json_score,
                audio: None,
                backing: None,
            })
            .unwrap();

        // .xianpu.zip practice pack roundtrip
        let pack_wav = make_pcm_wav(7_777);
        let pack_bytes = PracticePack {
            score: make_score("练琴包ZIP", "带伴奏练琴包", Some(102)),
            audio: Some(pack_wav.clone()),
            backing: Some(BackingMetadata {
                base_bpm: 102,
                sync_offset_sec: 0.25,
                loop_a_sec: Some(0.1),
                loop_b_sec: Some(0.5),
                ..BackingMetadata::default()
            }),
        }
        .into_archive()
        .unwrap();
        let parsed_pack = PracticePack::read(Cursor::new(pack_bytes)).unwrap();
        let zip_entry = lib.import(parsed_pack).unwrap();
        drop(lib);

        let reopened = Library::open(compat_dir.path()).unwrap();
        assert_eq!(reopened.song_count().unwrap(), 4);
        assert_eq!(reopened.load(&v1_entry.id).unwrap().pack.score.title, "旧口令V1");
        assert_eq!(reopened.load(&v2_entry.id).unwrap().pack.score.title, "V");
        assert!(reopened.load(&json_entry.id).unwrap().pack.score.lines[0].chords[0].before_char);
        let zip_reopened = reopened.load(&zip_entry.id).unwrap();
        assert_eq!(
            sha256_hex(zip_reopened.pack.audio.as_ref().unwrap()),
            sha256_hex(&pack_wav)
        );
        assert_eq!(zip_reopened.pack.backing.as_ref().unwrap().sync_offset_sec, 0.25);
    }

    // 4. Legacy .NET WPF directory read-only migration: byte-for-byte invariant on EVERY source file!
    {
        let wpf_dir = tempfile::tempdir().unwrap();
        let target_dir = tempfile::tempdir().unwrap();
        let audio_dir = wpf_dir.path().join("assets").join("audio");
        fs::create_dir_all(&audio_dir).unwrap();
        let legacy_wav = make_pcm_wav(3_210);
        let legacy_hash = sha256_hex(&legacy_wav);
        let rel_file = format!("{}.wav", &legacy_hash[..24]);
        fs::write(audio_dir.join(&rel_file), &legacy_wav).unwrap();
        fs::write(
            wpf_dir.path().join("settings.json"),
            r#"{"AuditionVolume":0.7,"BackingVolume":0.85}"#,
        )
        .unwrap();

        let legacy_db = wpf_dir.path().join("stringnote.db");
        let wpf_conn = Connection::open(&legacy_db).unwrap();
        wpf_conn
            .execute_batch(
                "PRAGMA journal_mode=WAL;
                 PRAGMA wal_autocheckpoint=0;
                 CREATE TABLE songs (
                     id TEXT PRIMARY KEY,
                     title TEXT NOT NULL,
                     artist TEXT NOT NULL,
                     original_key TEXT NOT NULL,
                     selected_key TEXT NOT NULL,
                     capo TEXT NOT NULL,
                     bpm INTEGER NOT NULL,
                     category TEXT NOT NULL,
                     favorite INTEGER NOT NULL,
                     chord_display_mode TEXT NOT NULL,
                     column_mode INTEGER NOT NULL,
                     show_chord_guide INTEGER NOT NULL,
                     show_tab_sections INTEGER NOT NULL,
                     sort_order INTEGER NOT NULL,
                     updated_at TEXT NOT NULL,
                     content_json TEXT NOT NULL
                 );
                 CREATE TABLE media_assets (id TEXT PRIMARY KEY, original_name TEXT, relative_path TEXT, sha256 TEXT, size_bytes INTEGER);
                 CREATE TABLE audio_deck_tracks (id TEXT PRIMARY KEY, asset_id TEXT, song_id TEXT,
                     loop_a_sec REAL, loop_b_sec REAL, speed_ratio REAL, detected_key TEXT,
                     user_key TEXT, is_minor INTEGER, last_played_at TEXT, sync_offset_sec REAL,
                     base_bpm INTEGER, title TEXT);
                 CREATE TABLE drill_best_bpms (drill_id TEXT PRIMARY KEY, best_bpm INTEGER);
                 CREATE TABLE theory_notes (
                     id TEXT PRIMARY KEY, title TEXT NOT NULL, tag TEXT NOT NULL, content TEXT NOT NULL,
                     tonic_pitch INTEGER NOT NULL, scale_id TEXT NOT NULL, tuning_id TEXT NOT NULL,
                     capo INTEGER NOT NULL, flags_json TEXT NOT NULL, updated_at TEXT NOT NULL
                 );",
            )
            .unwrap();
        wpf_conn
            .execute(
                "INSERT INTO songs VALUES (
                    'wpf-song-1', '旧WPF只读曲', '旧歌手', 'C', 'C', '', 96, '弹唱', 0,
                    'first-diagram', 0, 1, 1, 1, '2026-12-01T00:00:00Z', ?1
                )",
                [r#"{"Lines":[{"Text":"旧库不改一字节","Chords":[]}],"TabSections":[]}"#],
            )
            .unwrap();
        wpf_conn
            .execute(
                "INSERT INTO media_assets VALUES ('asset-1', 'legacy.wav', ?1, ?2, ?3)",
                params![format!("assets/audio/{rel_file}"), legacy_hash, legacy_wav.len() as i64],
            )
            .unwrap();
        wpf_conn
            .execute(
                "INSERT INTO audio_deck_tracks VALUES ('deck-1','asset-1','wpf-song-1',0.1,0.5,0.9,'C','C',0,'2026-12-01',0.0,96,'旧WPF只读曲')",
                [],
            )
            .unwrap();
        wpf_conn
            .execute("INSERT INTO drill_best_bpms VALUES ('d1', 110)", [])
            .unwrap();
        wpf_conn
            .execute(
                "INSERT INTO theory_notes VALUES ('n1', '旧收集卡片', 'CAGED', '只读迁移', 0, 'major', 'standard', 0, '{}', '2026-12-01T00:00:00Z')",
                [],
            )
            .unwrap();
        // Keep connection open with WAL frames present to verify read-only snapshot never mutates source!
        let before_manifest = directory_manifest(wpf_dir.path());

        let mut target = Library::open(target_dir.path()).unwrap();
        let report = target
            .migrate_legacy_directory(wpf_dir.path(), None, |_| Some(2.0))
            .unwrap();
        assert_eq!(report.songs_added, 1);
        assert_eq!(report.backings_bound, 1);
        assert_eq!(report.drill_entries_merged, 1);
        assert_eq!(report.notebook_cards_merged, 1);
        assert!(report.warnings.is_empty(), "{:?}", report.warnings);

        let after_manifest = directory_manifest(wpf_dir.path());
        assert_eq!(
            before_manifest, after_manifest,
            "legacy .NET directory must remain byte-for-byte identical after migration"
        );
        drop(wpf_conn);
    }
}

#[test]
fn readonly_disconnected_missing_backing_and_full_restore_with_safety_rollback() {
    // 1. Disconnected / non-existent external library must NEVER initialize an empty DB.
    let missing_root = tempfile::tempdir().unwrap();
    let missing_library = missing_root.path().join("disconnected-drive").join("library");
    assert!(Library::open_existing(&missing_library).is_err());
    assert!(!missing_library.exists());

    // 2. Build Library A with 3 songs, multi-step undo history, FTS Chinese lyrics,
    //    custom chords, notebook, real song, and PCM WAV audio.
    let lib_a_dir = tempfile::tempdir().unwrap();
    let lib_b_dir = tempfile::tempdir().unwrap();
    let ext_backup_dir = tempfile::tempdir().unwrap();

    let wav_a = make_pcm_wav(10_200);
    let wav_a_hash = sha256_hex(&wav_a);
    let deck_wav = make_pcm_wav(14_400);

    let (a1_id, a2_id, a3_id) = {
        let mut a = Library::open(lib_a_dir.path()).unwrap();
        let e1 = a
            .import(PracticePack {
                score: make_score("远山回声", "远山回声第一句", Some(96)),
                audio: Some(wav_a.clone()),
                backing: Some(BackingMetadata {
                    base_bpm: 96,
                    sync_offset_sec: 0.15,
                    ..BackingMetadata::default()
                }),
            })
            .unwrap();
        let e1_step1 = a
            .edit(&e1.id, e1.revision, |s| {
                s.lines[0].edit_text("远山回声修订一");
                Ok(())
            })
            .unwrap();
        let _e1_step2 = a
            .edit(&e1.id, e1_step1.revision, |s| {
                s.lines[0].edit_text("远山回声修订二");
                Ok(())
            })
            .unwrap();
        let e2 = a
            .import(PracticePack {
                score: make_score("风中木棉", "风中木棉纯谱", None),
                audio: None,
                backing: None,
            })
            .unwrap();
        let e3 = a
            .import(PracticePack {
                score: make_score("午夜独奏", "午夜独奏伴奏版", Some(110)),
                audio: Some(wav_a.clone()),
                backing: Some(BackingMetadata {
                    base_bpm: 110,
                    ..BackingMetadata::default()
                }),
            })
            .unwrap();
        a.upsert_custom_chord(LibraryCustomChord {
            key: "C".into(),
            name: "Cadd9".into(),
            frets: Some([None, Some(3), Some(2), Some(0), Some(3), Some(3)]),
            fingers: Some([0, 2, 1, 0, 3, 4]),
            suggestion_only: false,
        })
        .unwrap();
        a.save_theory_notebook(&[NotebookCard {
            id: "card-a".into(),
            title: "备份卡片A".into(),
            tag: "CAGED".into(),
            body: "A内容".into(),
            summary: "C major".into(),
            snapshot: serde_json::json!({}),
        }])
        .unwrap();
        a.add_real_song_track(
            "deck-a.wav",
            "audio/wav",
            1_700_000_000_000,
            RealSongSettings::default(),
            &deck_wav,
        )
        .unwrap();
        (e1.id, e2.id, e3.id)
    };

    // 3. Read-only library refuses every write/restore/cleanup while allowing search & backup export.
    let backup_path = ext_backup_dir.path().join("full-export.zip");
    {
        let db_before = fs::read(lib_a_dir.path().join("stringnote.db")).unwrap();
        let mut ro = Library::open_read_only(lib_a_dir.path()).unwrap();
        assert!(ro.is_read_only());
        assert_eq!(ro.song_count().unwrap(), 3);
        assert_eq!(ro.search("远山回声").unwrap().len(), 1);
        assert!(ro.export_score(&a1_id, 2).is_ok());
        assert!(ro.edit(&a1_id, 2, |_| Ok(())).is_err());
        assert!(ro.delete_score(&a2_id, 0).is_err());
        assert!(ro.create_manual_snapshot().is_err());
        assert!(ro.cleanup_unused_media("invalid").is_err());
        ro.export_backup_to_path(&backup_path).unwrap();
        assert_eq!(fs::read(lib_a_dir.path().join("stringnote.db")).unwrap(), db_before);
    }

    // 4. Populate Library B with local song + local notebook + local custom chord, then restore A's ZIP.
    let local_b_id = {
        let mut b = Library::open(lib_b_dir.path()).unwrap();
        let local_song = b
            .import(PracticePack {
                score: make_score("本机原曲B", "恢复后可用安全快照回退", Some(72)),
                audio: None,
                backing: None,
            })
            .unwrap();
        b.save_theory_notebook(&[NotebookCard {
            id: "card-b".into(),
            title: "本机卡片B".into(),
            tag: "音阶".into(),
            body: "B内容".into(),
            summary: "G major".into(),
            snapshot: serde_json::json!({}),
        }])
        .unwrap();
        b.upsert_custom_chord(LibraryCustomChord {
            key: "G".into(),
            name: "G6".into(),
            frets: Some([Some(3), Some(2), Some(0), Some(0), Some(0), Some(0)]),
            fingers: None,
            suggestion_only: false,
        })
        .unwrap();
        let summary = b.restore_backup_from_path(&backup_path).unwrap();
        assert_eq!(summary.songs, 3);
        assert_eq!(summary.assets, 2);
        assert_eq!(summary.notebook_cards, 2);
        assert_eq!(summary.real_songs, 1);
        local_song.id
    };

    // 5. Reopen Library B and verify counts, sampled content, undo/redo, audio SHA-256,
    //    merged local collections, FK & WAL invariants, and safety snapshot rollback!
    let safety_id = {
        let mut b = Library::open(lib_b_dir.path()).unwrap();
        assert_eq!(b.song_count().unwrap(), 3);
        let e1 = b.load(&a1_id).unwrap();
        assert_eq!(e1.pack.score.lines[0].text, "远山回声修订二");
        assert_eq!(e1.history.step, 2);
        assert!(e1.history.can_undo);
        assert_eq!(sha256_hex(e1.pack.audio.as_ref().unwrap()), wav_a_hash);
        let e2 = b.load(&a2_id).unwrap();
        assert_eq!(e2.pack.score.title, "风中木棉");
        let e3 = b.load(&a3_id).unwrap();
        assert_eq!(sha256_hex(e3.pack.audio.as_ref().unwrap()), wav_a_hash);

        // Undo works on restored history!
        let undone = b.move_history(&a1_id, e1.revision, HistoryAction::Undo).unwrap();
        assert_eq!(undone.score.lines[0].text, "远山回声修订一");
        let redone = b.move_history(&a1_id, undone.revision, HistoryAction::Redo).unwrap();
        assert_eq!(redone.score.lines[0].text, "远山回声修订二");

        // Local collections merged cleanly.
        assert_eq!(b.theory_notebook().unwrap().len(), 2);
        assert_eq!(b.custom_chords().unwrap().len(), 2);
        assert_eq!(b.real_song_tracks().unwrap().len(), 1);

        // Auto-created safety snapshot allows rolling back to Library B's original song!
        let snaps = b.list_snapshots().unwrap();
        let safety = snaps
            .iter()
            .find(|s| s.kind == "safety")
            .expect("restore must create a safety snapshot");
        safety.id.clone()
    };

    // 6. Missing backing audio on disk: score remains openable/editable/detachable/re-attachable,
    //    while full load & backup export report explicit missing-asset error.
    {
        let missing_asset = lib_b_dir.path().join("assets").join(&wav_a_hash);
        fs::remove_file(&missing_asset).unwrap();
        let mut b = Library::open(lib_b_dir.path()).unwrap();
        let playable = b.load_for_playback(&a1_id).unwrap();
        assert_eq!(playable.pack.score.title, "远山回声");
        assert!(b.load(&a1_id).is_err());
        assert!(b.export_backup().is_err());
        let edited = b
            .edit(&a1_id, playable.revision, |s| {
                s.lines[0].edit_text("缺失伴奏时仍可编辑");
                Ok(())
            })
            .unwrap();
        let detached = b.detach_backing(&a1_id, edited.revision).unwrap();
        assert!(detached.audio_path.is_none());
        let reattached = b
            .attach_backing(&a1_id, detached.revision, "restored.wav", wav_a.clone())
            .unwrap();
        assert_eq!(
            sha256_hex(&fs::read(reattached.audio_path.unwrap()).unwrap()),
            wav_a_hash
        );
        assert!(b.export_backup().is_ok());
    }

    // 7. Roll back via the safety snapshot and verify Library B's original song is restored!
    {
        let mut b = Library::open(lib_b_dir.path()).unwrap();
        b.restore_snapshot(&safety_id).unwrap();
        assert_eq!(b.song_count().unwrap(), 1);
        let original = b.load(&local_b_id).unwrap();
        assert_eq!(original.pack.score.title, "本机原曲B");
        assert_eq!(b.theory_notebook().unwrap().len(), 2);
        assert_eq!(b.custom_chords().unwrap().len(), 2);
    }
}

fn rewrite_zip_db(valid_zip: &[u8], mutate_db: impl FnOnce(&Connection)) -> Vec<u8> {
    let mut mutate_db = Some(mutate_db);
    let mut archive = ZipArchive::new(Cursor::new(valid_zip)).unwrap();
    let stage = tempfile::tempdir().unwrap();
    let db_path = stage.path().join("stringnote.db");

    let mut out = Cursor::new(Vec::new());
    {
        let mut writer = ZipWriter::new(&mut out);
        let deflated = SimpleFileOptions::default().compression_method(CompressionMethod::Deflated);
        let stored = SimpleFileOptions::default().compression_method(CompressionMethod::Stored);
        for index in 0..archive.len() {
            let mut entry = archive.by_index(index).unwrap();
            let name = entry.name().unwrap().into_owned();
            let mut data = Vec::new();
            entry.read_to_end(&mut data).unwrap();
            if name == "stringnote.db" {
                fs::write(&db_path, &data).unwrap();
                {
                    let conn = Connection::open(&db_path).unwrap();
                    conn.pragma_update(None, "foreign_keys", false).unwrap();
                    if let Some(mutate) = mutate_db.take() {
                        mutate(&conn);
                    }
                }
                let mutated = fs::read(&db_path).unwrap();
                writer.start_file(name, deflated).unwrap();
                writer.write_all(&mutated).unwrap();
            } else {
                let opts = if name.starts_with("assets/") { stored } else { deflated };
                writer.start_file(name, opts).unwrap();
                writer.write_all(&data).unwrap();
            }
        }
        writer.finish().unwrap();
    }
    out.into_inner()
}

fn zlib_compress(data: &[u8]) -> Vec<u8> {
    let mut encoder = ZlibEncoder::new(Vec::new(), Compression::fast());
    encoder.write_all(data).unwrap();
    encoder.finish().unwrap()
}

#[test]
fn r6_zip_and_snapshot_reject_mixed_corrupt_content_backing_history_and_step_without_touching_target() {
    // 1. Populate an isolated target library with original song + history + FTS + audio +
    //    independent collections (notebook, custom chords, drill progress, real song deck).
    let target_dir = tempfile::tempdir().unwrap();
    let target_wav = make_pcm_wav(4_321);
    let target_wav_hash = sha256_hex(&target_wav);
    let target_deck_wav = make_pcm_wav(8_765);

    let (target_song_id, target_rev, target_snap_count_before) = {
        let mut target = Library::open(target_dir.path()).unwrap();
        let entry = target
            .import(PracticePack {
                score: make_score("本机安全原曲", "星光落在旧吉他弦上", Some(88)),
                audio: Some(target_wav.clone()),
                backing: Some(BackingMetadata {
                    audio_entry: "audio/target.wav".into(),
                    original_file_name: "target.wav".into(),
                    base_bpm: 88,
                    sync_offset_sec: 0.25,
                    ..BackingMetadata::default()
                }),
            })
            .unwrap();
        let step1 = target
            .edit(&entry.id, entry.revision, |s| {
                s.lines[0].edit_text("星光落在旧吉他弦上修订一");
                Ok(())
            })
            .unwrap();
        target
            .save_theory_notebook(&[NotebookCard {
                id: "target-card-1".into(),
                title: "目标收集卡".into(),
                tag: "音阶".into(),
                body: "保持不变".into(),
                summary: "C major".into(),
                snapshot: serde_json::json!({}),
            }])
            .unwrap();
        target
            .upsert_custom_chord(LibraryCustomChord {
                key: "C".into(),
                name: "Cmaj9".into(),
                frets: Some([None, Some(3), Some(2), Some(4), Some(3), Some(0)]),
                fingers: None,
                suggestion_only: false,
            })
            .unwrap();
        let drill: DrillProgress = serde_json::from_value(serde_json::json!({
            "sessions": [{
                "kind": "stamp",
                "date": "2026-12-28",
                "presetId": "spider-1",
                "title": "爬格子基准",
                "bpm": 96,
                "seconds": 120
            }],
            "legacy": { "speeds": [], "bests": [], "days": [] }
        }))
        .unwrap();
        target.merge_drill_progress(drill).unwrap();
        target
            .add_real_song_track(
                "target-deck.wav",
                "audio/wav",
                1_700_000_000_000,
                RealSongSettings::default(),
                &target_deck_wav,
            )
            .unwrap();
        (entry.id, step1.revision, target.list_snapshots().unwrap().len())
    };
    let target_assets_before = directory_manifest(&target_dir.path().join("assets"));

    // 2. Build a mixed source library: first song GOOD (must NOT mask later bad song),
    //    second song GOOD initially with backing + 2 history steps, then exported cleanly.
    let source_dir = tempfile::tempdir().unwrap();
    let source_wav = make_pcm_wav(12_345);
    let source_wav_hash = sha256_hex(&source_wav);
    let (good_song_id, bad_song_id, valid_mixed_zip) = {
        let mut source = Library::open(source_dir.path()).unwrap();
        let good = source
            .import(PracticePack {
                score: make_score("首条正常曲谱", "首条绝密正常歌词MARKER_GOOD", Some(90)),
                audio: None,
                backing: None,
            })
            .unwrap();
        let second = source
            .import(PracticePack {
                score: make_score("次条待损坏曲谱", "次条原始歌词", Some(102)),
                audio: Some(source_wav.clone()),
                backing: Some(BackingMetadata {
                    audio_entry: "audio/src.wav".into(),
                    original_file_name: "src.wav".into(),
                    base_bpm: 102,
                    ..BackingMetadata::default()
                }),
            })
            .unwrap();
        let edited = source
            .edit(&second.id, second.revision, |s| {
                s.lines[0].edit_text("次条修订一次歌词");
                Ok(())
            })
            .unwrap();
        let _edited2 = source
            .edit(&second.id, edited.revision, |s| {
                s.lines[0].edit_text("次条修订二次歌词");
                Ok(())
            })
            .unwrap();
        let zip = source.export_backup().unwrap();
        (good.id, second.id, zip)
    };
    assert_ne!(good_song_id, bad_song_id);

    // 3. Test export rejecting a corrupted source DB WITHOUT clobbering an existing backup file.
    {
        let export_out_dir = tempfile::tempdir().unwrap();
        let existing_backup = export_out_dir.path().join("existing-good.zip");
        let sentinel = b"EXISTING_VALID_BACKUP_SENTINEL";
        fs::write(&existing_backup, sentinel).unwrap();

        let corrupt_src_dir = tempfile::tempdir().unwrap();
        {
            let mut copy_src = Library::open(corrupt_src_dir.path()).unwrap();
            copy_src.restore_backup(&valid_mixed_zip).unwrap();
        }
        {
            let raw = Connection::open(corrupt_src_dir.path().join("stringnote.db")).unwrap();
            raw.execute(
                "UPDATE songs SET content_json = '{\"Title\":\"绝密泄漏禁词SECRET_LEAK\", broken' WHERE id = ?1",
                [&bad_song_id],
            )
            .unwrap();
        }
        let corrupt_src = Library::open(corrupt_src_dir.path()).unwrap();
        let export_mem_err = corrupt_src.export_backup().unwrap_err().to_string();
        assert!(export_mem_err.contains("源库损坏"), "{export_mem_err}");
        assert!(export_mem_err.contains("曲谱正文"), "{export_mem_err}");
        assert!(export_mem_err.contains(&bad_song_id), "{export_mem_err}");
        assert!(!export_mem_err.contains("SECRET_LEAK"), "error must never echo JSON/lyrics: {export_mem_err}");
        assert!(!export_mem_err.contains("MARKER_GOOD"), "error must never echo lyrics: {export_mem_err}");

        let export_file_err = corrupt_src
            .export_backup_to_path(&existing_backup)
            .unwrap_err()
            .to_string();
        assert!(export_file_err.contains("源库损坏"), "{export_file_err}");
        assert!(export_file_err.contains(&bad_song_id), "{export_file_err}");
        assert_eq!(
            fs::read(&existing_backup).unwrap(),
            sentinel,
            "failed export must leave any existing backup file byte-for-byte intact"
        );
    }

    // 4. Corrupt the SECOND song while the first remains valid.
    type DbMutator = Box<dyn Fn(&Connection, &str)>;
    let cases: Vec<(&str, &str, Option<&str>, DbMutator)> = vec![
        (
            "revision_text",
            "曲谱修订号",
            None,
            Box::new(|conn, id| {
                conn.execute("UPDATE songs SET revision = 'broken' WHERE id = ?1", [id]).unwrap();
            }),
        ),
        (
            "revision_negative",
            "曲谱修订号",
            None,
            Box::new(|conn, id| {
                conn.execute("UPDATE songs SET revision = -1 WHERE id = ?1", [id]).unwrap();
            }),
        ),
        (
            "revision_unsafe_increment",
            "曲谱修订号",
            None,
            Box::new(|conn, id| {
                conn.execute("UPDATE songs SET revision = 9007199254740991 WHERE id = ?1", [id]).unwrap();
            }),
        ),
        (
            "title_blob",
            "曲谱标题",
            None,
            Box::new(|conn, id| {
                conn.execute("UPDATE songs SET title = X'FF' WHERE id = ?1", [id]).unwrap();
            }),
        ),
        (
            "corrupt_content_json",
            "曲谱正文",
            None,
            Box::new(|conn, bad_id| {
                conn.execute(
                    "UPDATE songs SET content_json = '{\"Title\":\"绝密正文SECRET_BODY\", invalid' WHERE id = ?1",
                    [bad_id],
                )
                .unwrap();
            }),
        ),
        (
            "corrupt_backing_json",
            "伴奏元数据",
            None,
            Box::new(|conn, bad_id| {
                conn.execute(
                    "UPDATE songs SET backing_json = '{\"BaseBpm\":\"绝密伴奏SECRET_BACKING\"}' WHERE id = ?1",
                    [bad_id],
                )
                .unwrap();
            }),
        ),
        (
            "dangling_backing_without_audio_ref",
            "伴奏引用",
            None,
            Box::new(|conn, bad_id| {
                conn.execute(
                    "UPDATE songs SET audio_sha256 = NULL WHERE id = ?1",
                    [bad_id],
                )
                .unwrap();
            }),
        ),
        (
            "corrupt_history_zlib",
            "历史修订快照",
            Some("step=1"),
            Box::new(|conn, bad_id| {
                conn.execute(
                    "UPDATE song_history SET snapshot = ?2 WHERE song_id = ?1 AND step = 1",
                    params![bad_id, b"not-valid-zlib-SECRET_ZLIB".as_slice()],
                )
                .unwrap();
            }),
        ),
        (
            "corrupt_history_json_inside_valid_zlib",
            "历史修订快照",
            Some("step=0"),
            Box::new(|conn, bad_id| {
                let bad_blob = zlib_compress(br#"{"Lines":"not-an-array-SECRET_HIST"}"#);
                conn.execute(
                    "UPDATE song_history SET snapshot = ?2 WHERE song_id = ?1 AND step = 0",
                    params![bad_id, bad_blob],
                )
                .unwrap();
            }),
        ),
        (
            "missing_current_history_step",
            "历史步骤",
            Some("step=99"),
            Box::new(|conn, bad_id| {
                conn.execute(
                    "UPDATE songs SET history_step = 99 WHERE id = ?1",
                    [bad_id],
                )
                .unwrap();
            }),
        ),
    ];

    // 5. Independently craft corrupt ZIP archives (both byte stream & desktop file path)
    //    AND corrupt local snapshot files in target/snapshots/, verifying BOTH entrypoints reject
    //    every corruption category cleanly without modifying target.
    let zip_stage = tempfile::tempdir().unwrap();
    // Build a persistent baseline snapshot DB whose media asset matches target_wav_hash
    // so media-file verification passes and content/history validation is what rejects.
    let snap_src_dir = tempfile::tempdir().unwrap();
    let (snap_bad_song_id, snap_baseline_bytes) = {
        let mut s = Library::open(snap_src_dir.path()).unwrap();
        let _g = s
            .import(PracticePack {
                score: make_score("快照首条正常", "快照首条正常歌词MARKER_SNAP_GOOD", Some(84)),
                audio: None,
                backing: None,
            })
            .unwrap();
        let b = s
            .import(PracticePack {
                score: make_score("快照次条待坏", "快照次条初始歌词", Some(96)),
                audio: Some(target_wav.clone()),
                backing: Some(BackingMetadata {
                    audio_entry: "audio/target.wav".into(),
                    original_file_name: "target.wav".into(),
                    base_bpm: 96,
                    ..BackingMetadata::default()
                }),
            })
            .unwrap();
        let b1 = s
            .edit(&b.id, b.revision, |score| {
                score.lines[0].edit_text("快照次条修订一");
                Ok(())
            })
            .unwrap();
        let _b2 = s
            .edit(&b.id, b1.revision, |score| {
                score.lines[0].edit_text("快照次条修订二");
                Ok(())
            })
            .unwrap();
        let snap = s.create_manual_snapshot().unwrap();
        let bytes = fs::read(snap_src_dir.path().join("snapshots").join(&snap.id)).unwrap();
        (b.id, bytes)
    };

    let target_snaps_dir = target_dir.path().join("snapshots");
    fs::create_dir_all(&target_snaps_dir).unwrap();
    let mut injected_snap_ids = Vec::new();

    {
        let mut target = Library::open(target_dir.path()).unwrap();
        for (idx, (case_name, expected_cat, expected_step, mutator)) in cases.iter().enumerate() {
            // 5a. Independently crafted corrupt ZIP (both bytes and path entrypoints)
            let bad_zip = rewrite_zip_db(&valid_mixed_zip, |conn| mutator(conn, &bad_song_id));
            let zip_err = target
                .restore_backup(&bad_zip)
                .unwrap_err()
                .to_string();
            assert!(zip_err.contains("整库备份"), "{case_name}: {zip_err}");
            assert!(zip_err.contains(expected_cat), "{case_name}: {zip_err}");
            assert!(zip_err.contains(&bad_song_id), "{case_name}: {zip_err}");
            if let Some(step_label) = expected_step {
                assert!(zip_err.contains(step_label), "{case_name}: {zip_err}");
            }
            for secret in ["SECRET_BODY", "SECRET_BACKING", "SECRET_ZLIB", "SECRET_HIST", "MARKER_GOOD"] {
                assert!(!zip_err.contains(secret), "{case_name}: leaked secret {secret}: {zip_err}");
            }

            let bad_zip_path = zip_stage.path().join(format!("{case_name}.zip"));
            fs::write(&bad_zip_path, &bad_zip).unwrap();
            let path_err = target
                .restore_backup_from_path(&bad_zip_path)
                .unwrap_err()
                .to_string();
            assert!(path_err.contains("整库备份") && path_err.contains(expected_cat) && path_err.contains(&bad_song_id), "{case_name}: {path_err}");

            // 5b. Independently crafted corrupt local snapshot in target/snapshots/
            let snap_id = format!("manual-180000000000{idx}-{:032x}.db", idx + 1);
            let snap_path = target_snaps_dir.join(&snap_id);
            fs::write(&snap_path, &snap_baseline_bytes).unwrap();
            {
                let conn = Connection::open(&snap_path).unwrap();
                conn.pragma_update(None, "foreign_keys", false).unwrap();
                mutator(&conn, &snap_bad_song_id);
            }
            injected_snap_ids.push(snap_id.clone());

            let snap_err = target
                .restore_snapshot(&snap_id)
                .unwrap_err()
                .to_string();
            assert!(snap_err.contains("本机历史快照"), "{case_name}: {snap_err}");
            assert!(snap_err.contains(expected_cat), "{case_name}: {snap_err}");
            assert!(snap_err.contains(&snap_bad_song_id), "{case_name}: {snap_err}");
            if let Some(step_label) = expected_step {
                assert!(snap_err.contains(step_label), "{case_name}: {snap_err}");
            }
            for secret in ["SECRET_BODY", "SECRET_BACKING", "SECRET_ZLIB", "SECRET_HIST", "MARKER_SNAP_GOOD"] {
                assert!(!snap_err.contains(secret), "{case_name}: leaked secret {secret}: {snap_err}");
            }
        }
    }

    // 6. Reopen target library from disk and verify item-by-item:
    //    songs, revisions, undo history, FTS search, media assets, independent collections,
    //    and ZERO safety snapshots created by rejected restores.
    {
        let mut reopened = Library::open(target_dir.path()).unwrap();
        assert_eq!(reopened.song_count().unwrap(), 1);
        let entry = reopened.load(&target_song_id).unwrap();
        assert_eq!(entry.revision, target_rev);
        assert_eq!(entry.pack.score.title, "本机安全原曲");
        assert_eq!(entry.pack.score.lines[0].text, "星光落在旧吉他弦上修订一");
        assert_eq!(entry.history.step, 1);
        assert!(entry.history.can_undo);
        assert_eq!(sha256_hex(entry.pack.audio.as_ref().unwrap()), target_wav_hash);

        // Undo & redo still work cleanly on reopened target!
        let undone = reopened
            .move_history(&target_song_id, entry.revision, HistoryAction::Undo)
            .unwrap();
        assert_eq!(undone.score.lines[0].text, "星光落在旧吉他弦上");
        let redone = reopened
            .move_history(&target_song_id, undone.revision, HistoryAction::Redo)
            .unwrap();
        assert_eq!(redone.score.lines[0].text, "星光落在旧吉他弦上修订一");

        // FTS search still finds original song and zero source songs.
        let found = reopened.search("旧吉他弦上").unwrap();
        assert_eq!(found.len(), 1);
        assert_eq!(found[0].id, target_song_id);
        assert!(reopened.search("首条正常").unwrap().is_empty());

        // Independent collections completely intact.
        let cards = reopened.theory_notebook().unwrap();
        assert_eq!(cards.len(), 1);
        assert_eq!(cards[0].id, "target-card-1");
        let chords = reopened.custom_chords().unwrap();
        assert_eq!(chords.len(), 1);
        assert_eq!(chords[0].name, "Cmaj9");
        let drill_json = serde_json::to_value(reopened.drill_progress().unwrap()).unwrap();
        assert_eq!(drill_json["sessions"].as_array().unwrap().len(), 1);
        let tracks = reopened.real_song_tracks().unwrap();
        assert_eq!(tracks.len(), 1);
        assert_eq!(tracks[0].name, "target-deck.wav");

        // Media directory untouched: no leaked source_wav from rejected ZIP restores.
        assert_eq!(
            directory_manifest(&target_dir.path().join("assets")),
            target_assets_before
        );
        assert!(!target_dir.path().join("assets").join(&source_wav_hash).exists());

        // ZERO safety snapshots created by any rejected restore.
        let snaps = reopened.list_snapshots().unwrap();
        assert_eq!(
            snaps.iter().filter(|s| s.kind == "safety").count(),
            0,
            "rejected restores must never create safety snapshots"
        );
        assert_eq!(
            snaps.len(),
            target_snap_count_before + injected_snap_ids.len()
        );
    }
}

#[test]
fn r6_valid_legacy_v1_v2_and_v3_restore_supports_edit_undo_redo_reopen_and_safety_rollback() {
    // Build a valid v2 legacy backup ZIP with null-default legacy fields, unknown fields,
    // and an intact song_history undo chain (steps 0 & 1).
    let legacy_score_step0 = serde_json::json!({
        "Title": "旧版V2曲谱",
        "originalKey": null,
        "selectedKey": "G",
        "tabSections": null,
        "LegacyTag": "preserve-me",
        "Lines": [{
            "Text": "旧版第一句",
            "AltLyrics": null,
            "Chords": [{ "Name": "G", "Position": 0, "BeforeChar": null, "ShapeId": null }]
        }]
    });
    let legacy_score_step1 = serde_json::json!({
        "Title": "旧版V2曲谱",
        "originalKey": null,
        "selectedKey": "G",
        "tabSections": null,
        "LegacyTag": "preserve-me",
        "Lines": [{
            "Text": "旧版第一句已编辑",
            "AltLyrics": null,
            "Chords": [{ "Name": "G", "Position": 0, "BeforeChar": null, "ShapeId": null }]
        }]
    });
    let v2_zip = {
        let stage = tempfile::tempdir().unwrap();
        let db_path = stage.path().join("v2.db");
        let conn = Connection::open(&db_path).unwrap();
        conn.execute_batch(
            "CREATE TABLE schema_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
             INSERT INTO schema_meta VALUES ('version', '2');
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
                 legacy_id TEXT UNIQUE,
                 history_step INTEGER NOT NULL DEFAULT 0
             );
             CREATE TABLE song_history (
                 song_id TEXT NOT NULL REFERENCES songs(id) ON DELETE CASCADE,
                 step INTEGER NOT NULL,
                 snapshot BLOB NOT NULL,
                 PRIMARY KEY(song_id, step)
             ) WITHOUT ROWID;
             CREATE VIRTUAL TABLE songs_fts USING fts5(
                 search_text, content='songs', content_rowid='row_id', tokenize='trigram'
             );
             CREATE TRIGGER songs_insert AFTER INSERT ON songs BEGIN
                 INSERT INTO songs_fts(rowid, search_text) VALUES (new.row_id, new.search_text);
             END;
             CREATE TRIGGER songs_update AFTER UPDATE OF search_text ON songs BEGIN
                 INSERT INTO songs_fts(songs_fts, rowid, search_text) VALUES ('delete', old.row_id, old.search_text);
                 INSERT INTO songs_fts(rowid, search_text) VALUES (new.row_id, new.search_text);
             END;",
        )
        .unwrap();
        let json0 = legacy_score_step0.to_string();
        let json1 = legacy_score_step1.to_string();
        conn.execute(
            "INSERT INTO songs(id, revision, title, artist, category, search_text, content_json, history_step)
             VALUES ('legacy-v2-song', 3, '旧版V2曲谱', '', '弹唱', '旧版V2曲谱 旧版第一句已编辑', ?1, 1)",
            [&json1],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO song_history(song_id, step, snapshot) VALUES ('legacy-v2-song', 0, ?1)",
            [zlib_compress(json0.as_bytes())],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO song_history(song_id, step, snapshot) VALUES ('legacy-v2-song', 1, ?1)",
            [zlib_compress(json1.as_bytes())],
        )
        .unwrap();
        drop(conn);

        let manifest = serde_json::json!({
            "format": "stringnote-library-backup",
            "version": 1,
            "songs": 1,
            "assets": 0
        })
        .to_string();
        let mut cursor = Cursor::new(Vec::new());
        {
            let mut zip = ZipWriter::new(&mut cursor);
            let opts = SimpleFileOptions::default().compression_method(CompressionMethod::Deflated);
            zip.start_file("manifest.json", opts).unwrap();
            zip.write_all(manifest.as_bytes()).unwrap();
            zip.start_file("stringnote.db", opts).unwrap();
            zip.write_all(&fs::read(&db_path).unwrap()).unwrap();
            zip.finish().unwrap();
        }
        cursor.into_inner()
    };

    let target_dir = tempfile::tempdir().unwrap();
    let local_id = {
        let mut target = Library::open(target_dir.path()).unwrap();
        let orig = target
            .import(PracticePack {
                score: make_score("恢复前本机曲", "安全快照可回退的本机歌词", Some(76)),
                audio: None,
                backing: None,
            })
            .unwrap();
        let summary = target.restore_backup(&v2_zip).unwrap();
        assert_eq!(summary.songs, 1);
        orig.id
    };

    // Reopen restored v2 library: edit, undo across migrated v2 history, redo, reopen, then rollback via safety snapshot.
    let safety_id = {
        let mut lib = Library::open(target_dir.path()).unwrap();
        let loaded = lib.load("legacy-v2-song").unwrap();
        assert_eq!(loaded.pack.score.lines[0].text, "旧版第一句已编辑");
        assert!(loaded.history.can_undo);
        let serialized = serde_json::to_value(&loaded.pack.score).unwrap();
        assert_eq!(serialized["LegacyTag"], serde_json::json!("preserve-me"));

        let edited = lib
            .edit("legacy-v2-song", loaded.revision, |s| {
                s.lines[0].edit_text("恢复后再编辑一句");
                Ok(())
            })
            .unwrap();
        let undo1 = lib
            .move_history("legacy-v2-song", edited.revision, HistoryAction::Undo)
            .unwrap();
        assert_eq!(undo1.score.lines[0].text, "旧版第一句已编辑");
        let undo2 = lib
            .move_history("legacy-v2-song", undo1.revision, HistoryAction::Undo)
            .unwrap();
        assert_eq!(undo2.score.lines[0].text, "旧版第一句");
        let redo1 = lib
            .move_history("legacy-v2-song", undo2.revision, HistoryAction::Redo)
            .unwrap();
        assert_eq!(redo1.score.lines[0].text, "旧版第一句已编辑");

        let safety = lib
            .list_snapshots()
            .unwrap()
            .into_iter()
            .find(|s| s.kind == "safety")
            .expect("valid v2 restore must create safety snapshot");
        safety.id
    };

    // Reopen again to confirm persisted state, then roll back via safety snapshot.
    {
        let mut lib = Library::open(target_dir.path()).unwrap();
        assert_eq!(
            lib.load("legacy-v2-song").unwrap().pack.score.lines[0].text,
            "旧版第一句已编辑"
        );
        lib.restore_snapshot(&safety_id).unwrap();
        assert_eq!(lib.song_count().unwrap(), 1);
        let restored_local = lib.load(&local_id).unwrap();
        assert_eq!(restored_local.pack.score.title, "恢复前本机曲");
    }
}
