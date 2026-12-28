//! P1-7 command-layer reusability, error classification, platform boundary,
//! and multi-threaded lock-order / deadlock-freedom regression tests.

use super::{
    CommandErrorKind, IpcErrorCode, STALE_ACTIVATION_ERROR, classify_command_error,
    edit_score_in_library, import_score_file_from_path, library::open_score_with_seq,
    load_decoded_score, load_practice_pack_for_export, split_nul_framed_payload,
    store_import_with_seq, test_pcm_wav,
};
use crate::backing::{BackingState, TabPreviewCacheKey, coordinator::PLAYBACK_CANCELLED};
use std::{
    fs,
    sync::{Arc, Barrier, Mutex, mpsc},
    thread,
    time::Duration,
};
use stringnote_audio::GuitarTone;
use stringnote_library::Library;
use stringnote_score::{BackingMetadata, PracticePack, Score};

fn sample_pack(title: &str, with_backing: bool) -> PracticePack {
    let mut score = Score::new_lyric_score();
    score.title = title.into();
    if with_backing {
        PracticePack {
            score,
            backing: Some(BackingMetadata {
                audio_entry: "audio/demo.wav".into(),
                original_file_name: "demo.wav".into(),
                base_bpm: 96,
                ..BackingMetadata::default()
            }),
            audio: Some(test_pcm_wav(2)),
        }
    } else {
        PracticePack {
            score,
            backing: None,
            audio: None,
        }
    }
}

#[test]
fn p17_command_error_classification_distinguishes_all_categories() {
    // Version conflicts
    for msg in [
        "曲谱已更新，请重新打开。",
        "曲谱刚刚更新，请关闭分享后重新打开。",
        "曲谱已更新或删除，请刷新曲库。",
        "曲谱版本无效。",
    ] {
        assert_eq!(
            classify_command_error(msg),
            CommandErrorKind::VersionConflict,
            "expected VersionConflict for: {msg}"
        );
    }

    // Cancellation / stale requests
    for msg in [
        STALE_ACTIVATION_ERROR,
        PLAYBACK_CANCELLED,
        "接收已取消，请在前台重试。",
        "播放已替换。",
    ] {
        assert_eq!(
            classify_command_error(msg),
            CommandErrorKind::Cancelled,
            "expected Cancelled for: {msg}"
        );
    }

    // Device unavailable
    for msg in [
        "无法打开音频输出设备：No output device",
        "声卡不可用，请检查输出设备",
        "找不到可用的麦克风输入",
        "audio device stream error",
    ] {
        assert_eq!(
            classify_command_error(msg),
            CommandErrorKind::DeviceUnavailable,
            "expected DeviceUnavailable for: {msg}"
        );
    }

    // File / storage errors
    for msg in [
        "找不到要打开的曲谱或练琴包。",
        "伴奏文件缺失。",
        "当前是只读旧曲库副本，未保存更改。",
        "本地已有同名摘要的音频资源，但内容已损坏（abcd）。请用完整曲库备份恢复。",
        "请先通过系统文件选择器选择备份文件。",
        "Permission denied (os error 13)",
    ] {
        assert_eq!(
            classify_command_error(msg),
            CommandErrorKind::FileError,
            "expected FileError for: {msg}"
        );
    }

    // Validation errors
    for msg in [
        "请选择 64 MiB 以内的非空音频。",
        "文件内容与曲谱或练琴包的后缀不一致。",
        "当前曲谱没有伴奏。",
        "伴奏导入请求缺少文件名。",
    ] {
        assert_eq!(
            classify_command_error(msg),
            CommandErrorKind::Validation,
            "expected Validation for: {msg}"
        );
    }
}

#[test]
fn p17_reusable_helpers_cover_framing_revision_conflicts_export_and_file_import() {
    // 1. NUL-framed payload parser
    let (hdr, body) =
        split_nul_framed_payload(b"track.wav\0RIFFDATA", Some(64), "缺少文件名").unwrap();
    assert_eq!(hdr, b"track.wav");
    assert_eq!(body, b"RIFFDATA");

    let missing_err = split_nul_framed_payload(b"no-nul-byte", Some(64), "缺少文件名").unwrap_err();
    assert_eq!(missing_err.kind(), CommandErrorKind::Validation);
    assert_eq!(missing_err.message(), "缺少文件名");

    let past_limit = split_nul_framed_payload(b"abcdef\0body", Some(4), "头超限").unwrap_err();
    assert_eq!(past_limit.kind(), CommandErrorKind::Validation);

    // 2. load_decoded_score & edit_score_in_library revision conflict handling
    let dir = tempfile::tempdir().unwrap();
    let library = Mutex::new(Library::open(dir.path()).unwrap());
    let backing = BackingState::default();

    let imported = store_import_with_seq(sample_pack("夜航", true), &library, &backing, Some(1))
        .expect("import pack");
    let decoded = load_decoded_score(&library, &imported.id, imported.revision).unwrap();
    assert_eq!(decoded.title, "夜航");

    let updated = edit_score_in_library(&library, &imported.id, imported.revision, |score| {
        score.set_favorite(true);
        Ok(())
    })
    .unwrap();
    assert_eq!(updated.revision, imported.revision + 1);

    let stale_decode = load_decoded_score(&library, &imported.id, imported.revision).unwrap_err();
    assert_eq!(stale_decode.kind(), CommandErrorKind::VersionConflict);

    // 3. load_practice_pack_for_export reads disk audio outside Mutex<Library> & checks revision
    let stale_export = load_practice_pack_for_export(&library, &imported.id, imported.revision)
        .err()
        .unwrap();
    assert_eq!(stale_export.kind(), CommandErrorKind::VersionConflict);

    let export_entry =
        load_practice_pack_for_export(&library, &imported.id, updated.revision).unwrap();
    assert!(export_entry.pack.audio.is_some());
    assert_eq!(export_entry.pack.score.title, "夜航");

    // Deleting the backing asset on disk must surface FileError cleanly.
    let asset_path = export_entry.audio_path.clone().unwrap();
    fs::remove_file(&asset_path).unwrap();
    let missing_audio = load_practice_pack_for_export(&library, &imported.id, updated.revision)
        .err()
        .unwrap();
    assert_eq!(missing_audio.kind(), CommandErrorKind::FileError);

    // 4. import_score_file_from_path validates path, size, and suffix-vs-header consistency
    let missing = import_score_file_from_path(
        &dir.path().join("does-not-exist.xianpu.json"),
        &library,
        &backing,
        Some(2),
    )
    .err()
    .unwrap();
    assert_eq!(missing.kind(), CommandErrorKind::FileError);

    let empty_path = dir.path().join("empty.xianpu.json");
    fs::write(&empty_path, b"").unwrap();
    let empty_err = import_score_file_from_path(&empty_path, &library, &backing, Some(3))
        .err()
        .unwrap();
    assert_eq!(empty_err.kind(), CommandErrorKind::Validation);

    let mismatch_path = dir.path().join("fake.xianpu.zip");
    fs::write(&mismatch_path, br#"{"Title":"NotZip","Lines":[]}"#).unwrap();
    let mismatch_err = import_score_file_from_path(&mismatch_path, &library, &backing, Some(4))
        .err()
        .unwrap();
    assert_eq!(mismatch_err.kind(), CommandErrorKind::Validation);

    let valid_json_path = dir.path().join("valid.xianpu.json");
    fs::write(&valid_json_path, r#"{"Title":"白昼","Lines":[]}"#.as_bytes()).unwrap();
    let opened_json =
        import_score_file_from_path(&valid_json_path, &library, &backing, Some(5)).unwrap();
    assert_eq!(opened_json.score.title, "白昼");
    assert!(opened_json.activated);

    let valid_pack_path = dir.path().join("valid.xianpu.zip");
    let archive_bytes = sample_pack("山谷", true).into_archive().unwrap();
    fs::write(&valid_pack_path, &archive_bytes).unwrap();
    let opened_pack =
        import_score_file_from_path(&valid_pack_path, &library, &backing, Some(6)).unwrap();
    assert_eq!(opened_pack.score.title, "山谷");
    assert!(opened_pack.backing.is_some());
    assert!(opened_pack.activated);
}

#[test]
fn p17_concurrent_slow_import_export_open_and_audio_checks_never_deadlock() {
    let dir = tempfile::tempdir().unwrap();
    let library = Arc::new(Mutex::new(Library::open(dir.path()).unwrap()));
    let backing = Arc::new(BackingState::default());

    let seed = store_import_with_seq(sample_pack("基线曲", true), &library, &backing, Some(10))
        .expect("seed score");
    let pack_file = dir.path().join("incoming.xianpu.zip");
    fs::write(&pack_file, sample_pack("慢盘导入", true).into_archive().unwrap()).unwrap();

    let barrier = Arc::new(Barrier::new(4));
    let (done_tx, done_rx) = mpsc::channel::<&'static str>();

    // Thread 1: slow-disk/decode imports interleaved with activation sequences.
    let t1 = {
        let lib = Arc::clone(&library);
        let audio = Arc::clone(&backing);
        let path = pack_file.clone();
        let barrier = Arc::clone(&barrier);
        let tx = done_tx.clone();
        thread::spawn(move || {
            barrier.wait();
            for i in 0..8u64 {
                // Simulate slow disk / decode latency strictly outside both locks.
                thread::sleep(Duration::from_millis(2));
                let seq = 100 + i * 2;
                let imported = import_score_file_from_path(&path, &lib, &audio, Some(seq))
                    .expect("concurrent file import must succeed");
                assert_eq!(imported.score.title, "慢盘导入");
            }
            tx.send("import").unwrap();
        })
    };

    // Thread 2: rapid opens mixing stale and fresh activation_seq (exercises BackingState <-> Library ordering).
    let t2 = {
        let lib = Arc::clone(&library);
        let audio = Arc::clone(&backing);
        let seed_id = seed.id.clone();
        let barrier = Arc::clone(&barrier);
        let tx = done_tx.clone();
        thread::spawn(move || {
            barrier.wait();
            for i in 0..16u64 {
                // Always stale seq=1 must be cancelled cleanly without blocking or regressing.
                let stale = open_score_with_seq(&lib, &audio, &seed_id, Some(1))
                    .err()
                    .expect("stale seq must be rejected");
                assert_eq!(stale.code, IpcErrorCode::StaleActivation);
                assert_eq!(classify_command_error(&stale.message), CommandErrorKind::Cancelled);

                // Monotonic seq succeeds (or returns StaleActivation if overtaken by Thread 1).
                let seq = 101 + i;
                match open_score_with_seq(&lib, &audio, &seed_id, Some(seq)) {
                    Ok(opened) => assert_eq!(opened.id, seed_id),
                    Err(err) => {
                        assert_eq!(err.code, IpcErrorCode::StaleActivation);
                        assert_eq!(classify_command_error(&err.message), CommandErrorKind::Cancelled);
                    }
                }
            }
            tx.send("open").unwrap();
        })
    };

    // Thread 3: concurrent practice-pack export disk reads + JSON decode outside Library lock.
    let t3 = {
        let lib = Arc::clone(&library);
        let seed_id = seed.id.clone();
        let seed_rev = seed.revision;
        let barrier = Arc::clone(&barrier);
        let tx = done_tx.clone();
        thread::spawn(move || {
            barrier.wait();
            for _ in 0..16 {
                let decoded = load_decoded_score(&lib, &seed_id, seed_rev).unwrap();
                assert_eq!(decoded.title, "基线曲");
                let exported = load_practice_pack_for_export(&lib, &seed_id, seed_rev).unwrap();
                assert!(exported.pack.audio.is_some());
            }
            tx.send("export").unwrap();
        })
    };

    // Thread 4: concurrent BackingState lock operations (loop validation, audition slot, tab prewarm).
    let t4 = {
        let audio = Arc::clone(&backing);
        let seed_id = seed.id.clone();
        let barrier = Arc::clone(&barrier);
        let tx = done_tx.clone();
        thread::spawn(move || {
            barrier.wait();
            for i in 0..16 {
                let _ = audio.validate_loop_end_for(&seed_id, 1.0);
                audio.clear_audition().expect("clear audition");
                let key = TabPreviewCacheKey::new(
                    seed_id.clone(),
                    0,
                    0,
                    None,
                    false,
                    90.0 + i as f64,
                    GuitarTone::Steel,
                );
                let _ = audio.prewarm_tab_preview(&seed_id, key, Vec::new(), 90.0, GuitarTone::Steel);
            }
            tx.send("audio").unwrap();
        })
    };

    let mut finished = Vec::new();
    for _ in 0..4 {
        let label = done_rx
            .recv_timeout(Duration::from_secs(10))
            .expect("concurrent workers deadlocked or timed out");
        finished.push(label);
    }
    t1.join().expect("t1 join");
    t2.join().expect("t2 join");
    t3.join().expect("t3 join");
    t4.join().expect("t4 join");
    assert_eq!(finished.len(), 4);

    // Final consistency check: 1 seed + 8 imports = 9 scores, active activation_seq never regressed.
    assert_eq!(library.lock().unwrap().song_count().unwrap(), 9);
    let snapshot = backing.active_score_snapshot().unwrap();
    assert!(snapshot.activation_seq >= 114);
}

#[test]
fn p17_platform_legacy_wpf_probe_stays_behind_platform_adapter() {
    let dir = crate::platform::default_legacy_wpf_dir();
    #[cfg(target_os = "windows")]
    if std::env::var_os("LOCALAPPDATA").is_some() {
        let path = dir.expect("Windows with LOCALAPPDATA should resolve legacy WPF path");
        assert!(path.ends_with("Xianpu"));
    }
    #[cfg(not(target_os = "windows"))]
    assert!(dir.is_none(), "non-Windows targets must never probe Windows WPF dir");
}
