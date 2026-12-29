//! Bidirectional Rust <-> TypeScript IPC contract tests.
//!
//! Reads the shared wire-format fixture `tests/ipc-contract-fixtures.json`:
//! 1. Deserializes TypeScript-constructed request payloads into real Rust command
//!    structs and executes real Rust validators (defaults, nulls, enum tags,
//!    numeric ranges, legacy unknown fields, and binary header/frame protocols).
//! 2. Verifies Rust rejects every invalid/out-of-range fixture independently.
//! 3. Serializes real Rust response structs and asserts exact equality with the
//!    shared fixture consumed by TypeScript `tests/ipc-contract.ts`.

use super::{
    CommandError, CommandErrorKind, ImportedScore, IpcCommandError, IpcErrorCode,
    STALE_ACTIVATION_ERROR, classify_command_error,
    backing_bind::{DeckBridgeUpload, SavePracticeSettingsRequest},
    library::{
        LibraryRestoreBackupResult, LibraryRestoreSnapshotResult, open_score_with_seq,
        restore_backup_bytes_with_cleanup, restore_backup_path_with_cleanup,
        restore_snapshot_with_cleanup,
    },
    load_practice_pack_for_export,
    score::{HeaderScoreState, MoveChordRequest, PrewarmTabPreviewRequest, StartTabPreviewRequest},
    test_pcm_wav, upload_body,
};
use crate::backing::{
    BackingInfo, BackingState,
    backing_track::{BackingPosition, BackingRequest, BackingStart, start_backing_for_state},
    guide_cache::{BackingGuidePreview, GuideVisit},
    metronome::MetronomeStatus,
    tab_preview::TabPreviewStatus,
};
use serde_json::Value;
use std::sync::Mutex;
use stringnote_library::{
    BackupSummary, HistoryAction, HistoryState, LegacyBackingImport, LegacyImport, Library,
    LibrarySort, ScoreMeta, ScoreState, SongNavigation, Summary,
};
use stringnote_score::{BackingMetadata, PracticePack, Score, ScoreHeaderEdit, decode_json};
use tauri::ipc::InvokeBody;

fn load_fixture() -> Value {
    let raw = include_str!("../../../tests/ipc-contract-fixtures.json");
    serde_json::from_str(raw).expect("ipc-contract-fixtures.json must be valid JSON")
}

#[test]
fn rust_deserializes_and_validates_all_ts_request_fixtures() {
    let fixture = load_fixture();
    let reqs = &fixture["tsRequests"];

    // 1. edit_score_header (all enum variants + empty clear + boundary values)
    let mut score = Score::new_lyric_score();
    for entry in reqs["editScoreHeader"].as_array().unwrap() {
        let edit: ScoreHeaderEdit = serde_json::from_value(entry["edit"].clone())
            .expect("TS ScoreHeaderEdit must deserialize in Rust");
        score
            .edit_header_changed(edit)
            .expect("valid TS ScoreHeaderEdit must pass Rust domain validation");
    }

    // 2. move_score_history (undo / redo enum names)
    let actions: Vec<HistoryAction> = reqs["moveScoreHistory"]
        .as_array()
        .unwrap()
        .iter()
        .map(|entry| serde_json::from_value(entry["action"].clone()).unwrap())
        .collect();
    assert_eq!(actions.len(), 2);

    // 3. save_practice_settings (null & non-null loop/speedRatio, validated against real Library)
    let dir = tempfile::tempdir().unwrap();
    let mut library = Library::open(dir.path()).unwrap();
    let imported = library
        .import(PracticePack {
            score: Score::new_lyric_score(),
            backing: Some(BackingMetadata {
                audio_entry: "audio/demo.wav".into(),
                original_file_name: "demo.wav".into(),
                base_bpm: 80,
                ..BackingMetadata::default()
            }),
            audio: Some(test_pcm_wav(2)),
        })
        .unwrap();
    let mut current_rev = imported.revision;
    let mut expected_speed: Option<f64> = None;
    for entry in reqs["savePracticeSettings"].as_array().unwrap() {
        let parsed: SavePracticeSettingsRequest =
            serde_json::from_value(entry["request"].clone())
                .expect("TS SavePracticeSettingsRequest must deserialize in Rust");
        assert!(parsed.bpm >= 24 && parsed.bpm <= 240);
        let (next_rev, meta) = library
            .save_practice_settings(
                &imported.id,
                current_rev,
                parsed.bpm,
                parsed.sync_offset,
                parsed.loop_range,
                parsed.speed_ratio,
            )
            .expect("valid TS practice settings must save through Library");
        current_rev = next_rev;
        if parsed.speed_ratio.is_some() {
            expected_speed = parsed.speed_ratio;
        }
        let info = BackingInfo::from(meta);
        assert_eq!(info.bpm, parsed.bpm);
        assert_eq!(info.loop_a, parsed.loop_range.map(|(a, _)| a));
        assert_eq!(info.loop_b, parsed.loop_range.map(|(_, b)| b));
        // `speedRatio: null` preserves the existing stored speed rather than clearing it.
        assert_eq!(info.speed_ratio, expected_speed);
    }

    // 4. DeckBridgeUpload headers (existing target + new song target=null)
    for entry in reqs["deckBridgeHeaders"].as_array().unwrap() {
        let header: DeckBridgeUpload = serde_json::from_value(entry.clone())
            .expect("TS DeckBridgeHeader must deserialize in Rust");
        assert!(!header.filename.is_empty());
        if let Some(target) = &header.target {
            assert!(!target.id.is_empty());
            assert!(target.revision > 0);
        }
    }

    // 5. Playback requests (BackingRequest, StartTabPreviewRequest, PrewarmTabPreviewRequest)
    for entry in reqs["backingStartRequests"].as_array().unwrap() {
        let req: BackingRequest = serde_json::from_value(entry["request"].clone())
            .expect("TS BackingRequest must deserialize in Rust");
        assert!((0.5..=1.5).contains(&req.speed));
    }
    for entry in reqs["startTabPreviewRequests"].as_array().unwrap() {
        let req: StartTabPreviewRequest = serde_json::from_value(entry["request"].clone())
            .expect("TS StartTabPreviewRequest must deserialize in Rust");
        assert!(req.bpm > 0.0);
    }
    let prewarm: PrewarmTabPreviewRequest =
        serde_json::from_value(reqs["prewarmTabPreview"]["request"].clone())
            .expect("TS PrewarmTabPreviewRequest must deserialize in Rust");
    assert_eq!(prewarm.tone.as_deref(), Some("overdrive"));

    // 6. MoveChordRequest, edit_lyric Option<&str>, LibrarySort enum
    let moved: MoveChordRequest = serde_json::from_value(reqs["moveChord"].clone())
        .expect("TS MoveChordRequest must deserialize in Rust");
    assert_eq!(moved.target_line_index, Some(1));

    for entry in reqs["editLyric"].as_array().unwrap() {
        let alt: Option<String> = serde_json::from_value(entry["alternate"].clone())
            .expect("TS edit_lyric.alternate must deserialize as Option<String>");
        assert!(alt.is_none() || alt.as_deref() == Some("第二遍歌词"));
    }

    let sorts: Vec<LibrarySort> = reqs["librarySorts"]
        .as_array()
        .unwrap()
        .iter()
        .map(|v| serde_json::from_value(v.clone()).expect("TS LibrarySort must deserialize"))
        .collect();
    assert_eq!(
        sorts,
        vec![LibrarySort::Recent, LibrarySort::TitleAsc, LibrarySort::BackingFirst]
    );
}

#[test]
fn rust_independently_rejects_invalid_and_out_of_range_fixtures() {
    let fixture = load_fixture();
    let invalid = &fixture["invalidRequests"];

    // 1. ScoreHeaderEdit domain & enum rejections
    let mut score = Score::new_lyric_score();
    for raw in invalid["scoreHeaderEdits"].as_array().unwrap() {
        let outcome = serde_json::from_value::<ScoreHeaderEdit>(raw.clone())
            .map_err(|e| e.to_string())
            .and_then(|edit| score.edit_header_changed(edit).map_err(str::to_owned));
        assert!(outcome.is_err(), "expected rejection for header edit: {raw}");
    }

    // 2. HistoryAction wrong casing / unknown variant
    for raw in invalid["historyActions"].as_array().unwrap() {
        assert!(
            serde_json::from_value::<HistoryAction>(raw.clone()).is_err(),
            "expected HistoryAction rejection for {raw}"
        );
    }

    // 3. Practice settings out-of-range rejection in Library
    let dir = tempfile::tempdir().unwrap();
    let mut library = Library::open(dir.path()).unwrap();
    let imported = library
        .import(PracticePack {
            score: Score::new_lyric_score(),
            backing: Some(BackingMetadata {
                audio_entry: "audio/demo.wav".into(),
                original_file_name: "demo.wav".into(),
                base_bpm: 90,
                ..BackingMetadata::default()
            }),
            audio: Some(test_pcm_wav(2)),
        })
        .unwrap();
    for raw in invalid["practiceSettingsRangeErrors"].as_array().unwrap() {
        let req: SavePracticeSettingsRequest = serde_json::from_value(raw.clone()).unwrap();
        let err = library.save_practice_settings(
            &imported.id,
            imported.revision,
            req.bpm,
            req.sync_offset,
            req.loop_range,
            req.speed_ratio,
        );
        assert!(err.is_err(), "expected Library range rejection for {raw}");
    }

    // 4. BackingRequest speed & loop range rejections in start_backing_for_state
    let lib_mutex = Mutex::new(library);
    let backing_state = BackingState::default();
    let loaded = lib_mutex
        .lock()
        .unwrap()
        .load_for_playback(&imported.id)
        .unwrap();
    let _ = super::activate(loaded, &backing_state).unwrap();
    for raw in invalid["backingStartRangeErrors"].as_array().unwrap() {
        let mut req: BackingRequest = serde_json::from_value(raw.clone()).unwrap();
        let gen_id = backing_state
            .claim_backing_for_test(&imported.id, "contract-test", None)
            .unwrap();
        req.generation = gen_id;
        let err = start_backing_for_state(&backing_state, &lib_mutex, req);
        assert!(err.is_err(), "expected backing start range rejection for {raw}");
    }

    // 5. edit_lyric.alternate rejects non-string array (regression guard for former TS bug)
    assert!(
        serde_json::from_value::<Option<String>>(invalid["editLyricBadAlternate"].clone()).is_err()
    );

    // 6. Invalid activation_seq header strings rejected
    for raw in invalid["badActivationSeqHeaders"].as_array().unwrap() {
        let s = raw.as_str().unwrap();
        assert!(s.trim().parse::<u64>().is_err(), "expected invalid u64: {s}");
    }
}

#[test]
fn binary_frames_headers_and_android_base64_match_shared_contract() {
    let fixture = load_fixture();
    let bin = &fixture["binaryContracts"];

    // 1. activationSeq header parsing
    assert_eq!(bin["activationSeq"]["headerName"].as_str(), Some("x-activation-seq"));
    let seq_str = bin["activationSeq"]["headerValue"].as_str().unwrap();
    assert_eq!(seq_str.parse::<u64>().unwrap(), bin["activationSeq"]["seq"].as_u64().unwrap());

    // 2. attach_backing NUL-separated frame + Android binaryBase64 equivalence
    let attach = &bin["attachBacking"];
    assert_eq!(attach["idHeader"].as_str(), Some("x-score-id"));
    assert_eq!(attach["revisionHeader"].as_str(), Some("x-score-revision"));
    let filename = attach["filename"].as_str().unwrap();
    let body_bytes: Vec<u8> = attach["bodyBytes"]
        .as_array()
        .unwrap()
        .iter()
        .map(|v| v.as_u64().unwrap() as u8)
        .collect();
    let mut raw_frame = filename.as_bytes().to_vec();
    raw_frame.push(0);
    raw_frame.extend_from_slice(&body_bytes);

    let android_b64 = attach["androidBase64"].as_str().unwrap();
    let raw_body = InvokeBody::Raw(raw_frame.clone());
    let android_body = InvokeBody::Json(serde_json::json!({ "binaryBase64": android_b64 }));
    let decoded_raw = upload_body(&raw_body, 1024).unwrap();
    let decoded_android = upload_body(&android_body, 1024).unwrap();
    assert_eq!(decoded_raw.as_ref(), decoded_android.as_ref());
    let sep = decoded_android.iter().position(|&b| b == 0).unwrap();
    assert_eq!(std::str::from_utf8(&decoded_android[..sep]).unwrap(), filename);
    assert_eq!(&decoded_android[sep + 1..], body_bytes.as_slice());

    // 3. bind_deck_track JSON-NUL-audio frame parsing
    let deck = &bin["bindDeckTrack"];
    let header_json = serde_json::to_vec(&deck["header"]).unwrap();
    let deck_body: Vec<u8> = deck["bodyBytes"]
        .as_array()
        .unwrap()
        .iter()
        .map(|v| v.as_u64().unwrap() as u8)
        .collect();
    let mut deck_frame = header_json;
    deck_frame.push(0);
    deck_frame.extend_from_slice(&deck_body);
    let sep = deck_frame.iter().position(|&b| b == 0).unwrap();
    let parsed_deck: DeckBridgeUpload = serde_json::from_slice(&deck_frame[..sep]).unwrap();
    assert_eq!(parsed_deck.filename, "riff.wav");
    assert_eq!(parsed_deck.target.as_ref().unwrap().id, "song-42");
    assert_eq!(parsed_deck.target.as_ref().unwrap().revision, 9);
    assert_eq!(parsed_deck.loop_range, Some((0.5, 2.5)));
    assert_eq!(parsed_deck.speed, Some(0.75));
    assert_eq!(parsed_deck.tonic, Some(4));
    assert!(!parsed_deck.minor);
    assert_eq!(&deck_frame[sep + 1..], deck_body.as_slice());

    // 4. import_lyrics NUL stripping + UTF-8 title framing
    let lyrics = &bin["importLyrics"];
    let sanitized = lyrics["titleWithNull"].as_str().unwrap().replace('\0', "");
    assert_eq!(sanitized, lyrics["sanitizedTitle"].as_str().unwrap());
}

#[test]
fn legacy_score_preserves_unknown_fields_and_null_defaults() {
    let fixture = load_fixture();
    let raw_bytes = serde_json::to_vec(&fixture["legacyScoreInput"]).unwrap();
    let decoded: Score = decode_json(&raw_bytes).expect("legacy Score must decode cleanly");
    assert_eq!(decoded.title, "旧版曲谱");
    assert_eq!(decoded.original_key, "");
    assert_eq!(decoded.selected_key, "E");
    assert_eq!(decoded.bpm(), Some(92));
    assert!(decoded.tab_sections.is_empty());
    assert!(decoded.lines[0].alt_lyrics.is_empty());
    assert!(!decoded.lines[0].chords[0].before_char);
    assert_eq!(decoded.lines[0].chords[0].shape_id, "");

    let reserialized = serde_json::to_value(&decoded).unwrap();
    assert_eq!(reserialized["LegacyWpfId"], serde_json::json!(10086));
    assert_eq!(
        reserialized["UnknownNested"],
        serde_json::json!({ "source": "dotnet-1.9", "flags": [1, 2] })
    );
    assert_eq!(reserialized["Lines"][0]["LegacyLineTag"], serde_json::json!("keep-line"));
    assert_eq!(reserialized["Lines"][0]["Chords"][0]["LegacyChordTag"], serde_json::json!("keep"));

    // BackingMetadata null defaults + unknown-field preservation + clean BackingInfo IPC projection
    let backing_bytes = serde_json::to_vec(&fixture["legacyBackingMetadataInput"]).unwrap();
    let backing: BackingMetadata =
        decode_json(&backing_bytes).expect("legacy BackingMetadata must decode cleanly");
    assert_eq!(backing.detected_key, "");
    assert_eq!(backing.user_key, "");
    assert!(!backing.is_minor);
    assert_eq!(
        backing.other.get("LegacyBackingTag"),
        Some(&serde_json::json!("preserve-backing-ext"))
    );
    let backing_json = serde_json::to_value(&backing).unwrap();
    assert_eq!(backing_json["LegacyBackingTag"], serde_json::json!("preserve-backing-ext"));
    let info = BackingInfo::from(backing);
    assert_eq!(info.bpm, 92);
    assert_eq!(info.speed_ratio, Some(0.85));
    assert_eq!(info.track_name, "demo.wav");
}

#[test]
fn rust_serialized_responses_match_shared_contract_fixture() {
    let fixture = load_fixture();
    let expected = &fixture["rustResponses"];

    let sample_score = |title: &str, orig: &str, sel: &str| {
        let mut score = Score::default();
        score.title = title.into();
        score.original_key = orig.into();
        score.selected_key = sel.into();
        score
    };

    let imported = ImportedScore {
        id: "song-1".into(),
        revision: 1,
        score: sample_score("示范曲", "C", "C"),
        history: HistoryState {
            step: 0,
            can_undo: false,
            can_redo: false,
        },
        backing: Some(BackingInfo {
            bpm: 92,
            sync_offset: 0.75,
            loop_a: Some(1.25),
            loop_b: Some(8.5),
            speed_ratio: Some(0.85),
            track_name: "demo.wav".into(),
        }),
        activated: true,
    };
    assert_eq!(serde_json::to_value(&imported).unwrap(), expected["importedScore"]);

    let header_with_backing = HeaderScoreState {
        state: ScoreState {
            revision: 3,
            score: sample_score("示范曲", "D", "C"),
            history: HistoryState {
                step: 1,
                can_undo: true,
                can_redo: false,
            },
        },
        backing: Some(BackingInfo {
            bpm: 88,
            sync_offset: 0.0,
            loop_a: None,
            loop_b: None,
            speed_ratio: None,
            track_name: "demo.wav".into(),
        }),
    };
    assert_eq!(
        serde_json::to_value(&header_with_backing).unwrap(),
        expected["headerScoreStateWithBacking"]
    );

    let header_without_backing = HeaderScoreState {
        state: ScoreState {
            revision: 2,
            score: sample_score("纯弹唱", "", ""),
            history: HistoryState {
                step: 1,
                can_undo: true,
                can_redo: true,
            },
        },
        backing: None,
    };
    assert_eq!(
        serde_json::to_value(&header_without_backing).unwrap(),
        expected["headerScoreStateWithoutBacking"]
    );

    let score_state = ScoreState {
        revision: 2,
        score: sample_score("纯弹唱", "", ""),
        history: HistoryState {
            step: 1,
            can_undo: true,
            can_redo: false,
        },
    };
    let score_state_json = serde_json::to_value(&score_state).unwrap();
    assert!(score_state_json.get("backing").is_none());
    assert_eq!(score_state_json, expected["scoreState"]);

    let save_settings_tuple = (
        5_i64,
        BackingInfo {
            bpm: 96,
            sync_offset: 0.5,
            loop_a: Some(1.0),
            loop_b: Some(4.0),
            speed_ratio: Some(0.75),
            track_name: "demo.wav".into(),
        },
    );
    assert_eq!(
        serde_json::to_value(&save_settings_tuple).unwrap(),
        expected["savePracticeSettings"]
    );

    let active_snapshot = crate::backing::coordinator::ActiveScoreSnapshot {
        score_id: Some("song-1".into()),
        activation_seq: 7,
        native_epoch: 3,
    };
    assert_eq!(
        serde_json::to_value(&active_snapshot).unwrap(),
        expected["activeScoreSnapshot"]
    );

    let backing_start = BackingStart {
        duration: 180.5,
        position: 1.25,
        guide_visits: vec![GuideVisit {
            section: 0,
            bar: 0,
            start: 0.5,
            end: 2.5,
            columns: vec![(0.5, 1.0, 0.0, 1.0)],
        }],
        guide_first_note: Some(0.5),
    };
    assert_eq!(
        serde_json::to_value(&backing_start).unwrap(),
        expected["backingStart"]
    );

    let backing_position = BackingPosition {
        score_id: Some("song-1".into()),
        generation: 4,
        position: 12.5,
        finished: false,
        paused: true,
    };
    assert_eq!(
        serde_json::to_value(&backing_position).unwrap(),
        expected["backingPosition"]
    );

    let guide_preview = BackingGuidePreview {
        guide_visits: vec![GuideVisit {
            section: 0,
            bar: 1,
            start: 2.5,
            end: 4.5,
            columns: vec![(2.5, 3.5, 0.0, 2.0)],
        }],
        guide_first_note: None,
    };
    assert_eq!(
        serde_json::to_value(&guide_preview).unwrap(),
        expected["backingGuidePreview"]
    );

    let tab_variants = vec![
        TabPreviewStatus::CountIn {
            beat: 2,
            total: 4,
            paused: false,
        },
        TabPreviewStatus::Playing {
            bar: 3,
            column: 8,
            revision: 5,
        },
        TabPreviewStatus::Paused {
            bar: 3,
            column: 8,
            revision: 5,
        },
        TabPreviewStatus::Finished,
    ];
    assert_eq!(
        serde_json::to_value(&tab_variants).unwrap(),
        expected["tabPreviewStatusVariants"]
    );

    let metro = MetronomeStatus {
        bpm: 96,
        beats: 4,
        volume: 0.5,
        playing: true,
        tray_preset: false,
    };
    assert_eq!(serde_json::to_value(metro).unwrap(), expected["metronomeStatus"]);

    let summary = Summary {
        has_backing: true,
        backing_bytes: Some(1024),
        legacy_updated_at: None,
        id: "song-1".into(),
        title: "普通朋友".into(),
        artist: "陶喆".into(),
        category: "弹唱".into(),
        favorite: true,
        key: "E".into(),
        capo: "1".into(),
    };
    assert_eq!(serde_json::to_value(&summary).unwrap(), expected["librarySummary"]);

    let meta = ScoreMeta {
        id: "song-1".into(),
        revision: 4,
        title: "普通朋友".into(),
        artist: "陶喆".into(),
        category: "弹唱".into(),
        favorite: true,
        has_backing: true,
    };
    assert_eq!(serde_json::to_value(&meta).unwrap(), expected["libraryScoreMeta"]);

    let nav = SongNavigation {
        total: 10,
        position: Some(2),
        prev_id: Some("song-0".into()),
        prev_title: Some("前曲".into()),
        next_id: None,
        next_title: None,
    };
    assert_eq!(serde_json::to_value(&nav).unwrap(), expected["songNavigation"]);

    let legacy_import = LegacyImport {
        added: 3,
        skipped: 1,
        backing_tracks: 2,
        first_added_id: Some("song-1".into()),
        wal_mode: true,
    };
    assert_eq!(
        serde_json::to_value(&legacy_import).unwrap(),
        expected["legacyImport"]
    );

    let legacy_backing = LegacyBackingImport {
        bound_ids: vec!["song-1".into()],
        already_bound: 1,
        unmatched: 0,
        unavailable: 0,
        independent_added: 2,
        independent_existing: 0,
    };
    assert_eq!(
        serde_json::to_value(&legacy_backing).unwrap(),
        expected["legacyBackingImport"]
    );

    let restore_snap_clean = LibraryRestoreSnapshotResult {
        committed: true,
        playback_cleared: true,
        playback_cleanup_warning: None,
    };
    assert_eq!(
        serde_json::to_value(&restore_snap_clean).unwrap(),
        expected["restoreSnapshotClean"]
    );

    let restore_snap_warn = LibraryRestoreSnapshotResult {
        committed: true,
        playback_cleared: false,
        playback_cleanup_warning: Some("曲库已恢复，但清理旧播放状态失败：音频锁异常".into()),
    };
    assert_eq!(
        serde_json::to_value(&restore_snap_warn).unwrap(),
        expected["restoreSnapshotPlaybackWarning"]
    );

    let sample_backup_summary = BackupSummary {
        songs: 3,
        assets: 2,
        notebook_cards: 4,
        drill_records: 5,
        real_songs: 1,
    };
    let restore_backup_clean = LibraryRestoreBackupResult {
        committed: true,
        playback_cleared: true,
        playback_cleanup_warning: None,
        summary: sample_backup_summary.clone(),
    };
    assert_eq!(
        serde_json::to_value(&restore_backup_clean).unwrap(),
        expected["restoreBackupClean"]
    );

    let restore_backup_warn = LibraryRestoreBackupResult {
        committed: true,
        playback_cleared: false,
        playback_cleanup_warning: Some("曲库已恢复，但清理旧播放状态失败：音频锁异常".into()),
        summary: sample_backup_summary,
    };
    assert_eq!(
        serde_json::to_value(&restore_backup_warn).unwrap(),
        expected["restoreBackupPlaybackWarning"]
    );
}

#[test]
fn r5_structured_open_score_error_codes_and_non_missing_error_isolation() {
    let fixture = load_fixture();
    let expected_errors = &fixture["rustErrors"];

    // 1. Exact JSON wire-format agreement for structured IPC error payloads.
    assert_eq!(
        serde_json::to_value(IpcCommandError::from(CommandError::score_not_found(
            "曲谱不存在或已删除。"
        )))
        .unwrap(),
        expected_errors["scoreNotFound"]
    );
    assert_eq!(
        serde_json::to_value(IpcCommandError::from(CommandError::stale_activation(
            STALE_ACTIVATION_ERROR
        )))
        .unwrap(),
        expected_errors["staleActivation"]
    );
    assert_eq!(
        serde_json::to_value(IpcCommandError::from(CommandError::cancelled(
            "操作已取消。"
        )))
        .unwrap(),
        expected_errors["cancelled"]
    );
    assert_eq!(
        serde_json::to_value(CommandError::restore_rejected(
            "整库备份校验失败（曲谱正文 · song_id=bad-1）：曲谱 JSON 无法解析为有效曲谱。 当前曲库未修改。"
        ))
        .unwrap(),
        expected_errors["restoreRejected"]
    );

    // Rust text classifier must NEVER infer ScoreNotFound from message strings.
    for prose in [
        "曲谱不存在或已删除。",
        "无法确认曲谱不存在，连接中断",
        "Query returned no rows",
    ] {
        assert_ne!(
            classify_command_error(prose),
            CommandErrorKind::ScoreNotFound,
            "text classifier must never invent ScoreNotFound for: {prose}"
        );
    }

    // 2. Isolated SQLite library: missing B returns SCORE_NOT_FOUND, valid C activates cleanly.
    let dir = tempfile::tempdir().unwrap();
    let mut library = Library::open(dir.path()).unwrap();
    let song_c = library
        .import(PracticePack {
            score: Score::new_lyric_score(),
            backing: Some(BackingMetadata {
                audio_entry: "audio/c.wav".into(),
                original_file_name: "c.wav".into(),
                base_bpm: 92,
                ..BackingMetadata::default()
            }),
            audio: Some(test_pcm_wav(2)),
        })
        .unwrap();
    let audio_asset = song_c.audio_path.clone().expect("song C has backing asset");
    let lib_mutex = Mutex::new(library);
    let backing_state = BackingState::default();

    let missing_err = open_score_with_seq(
        &lib_mutex,
        &backing_state,
        "ffffffffffffffffffffffffffffffff",
        Some(1),
    )
    .err()
    .expect("missing B must fail");
    assert_eq!(missing_err.code, IpcErrorCode::ScoreNotFound);
    assert_eq!(
        serde_json::to_value(&missing_err).unwrap(),
        expected_errors["scoreNotFound"]
    );

    let opened_c = open_score_with_seq(&lib_mutex, &backing_state, &song_c.id, Some(2))
        .expect("valid C must open cleanly");
    assert!(opened_c.activated);

    // 3. Stale sequence fails BEFORE DB lookup with STALE_ACTIVATION (even for a missing ID).
    let stale_err = open_score_with_seq(
        &lib_mutex,
        &backing_state,
        "ffffffffffffffffffffffffffffffff",
        Some(2),
    )
    .err()
    .expect("stale seq must fail");
    assert_eq!(stale_err.code, IpcErrorCode::StaleActivation);
    assert_eq!(
        serde_json::to_value(&stale_err).unwrap(),
        expected_errors["staleActivation"]
    );

    // 4. Valid score with missing backing media file: open still succeeds, and export returns FILE_ERROR (never SCORE_NOT_FOUND).
    std::fs::remove_file(&audio_asset).unwrap();
    let reopened_without_media =
        open_score_with_seq(&lib_mutex, &backing_state, &song_c.id, Some(3))
            .expect("missing backing audio must not block opening score");
    assert!(reopened_without_media.activated);
    let export_err = load_practice_pack_for_export(&lib_mutex, &song_c.id, song_c.revision)
        .err()
        .expect("exporting missing backing must fail");
    assert_eq!(export_err.kind(), CommandErrorKind::FileError);
    assert_eq!(export_err.code(), IpcErrorCode::FileError);
    assert_ne!(export_err.code(), IpcErrorCode::ScoreNotFound);

    // 5. Generic/ambiguous boxed errors (even if their text mentions "曲谱不存在" or "Query returned no rows")
    //    must NEVER be converted to SCORE_NOT_FOUND unless the actual typed ScoreNotFoundError is returned.
    for deceptive in [
        "无法确认曲谱不存在，连接中断",
        "Query returned no rows",
        "曲谱不存在或已删除。",
    ] {
        let boxed: Box<dyn std::error::Error + Send + Sync> = deceptive.into();
        let converted = CommandError::from_boxed_error(boxed);
        assert_ne!(
            converted.code(),
            IpcErrorCode::ScoreNotFound,
            "plain string boxed error must never produce SCORE_NOT_FOUND: {deceptive}"
        );
    }
}

#[test]
fn r7_all_three_restore_entrypoints_report_commit_and_playback_cleanup_consistently() {
    let source_dir = tempfile::tempdir().unwrap();
    let target_dir = tempfile::tempdir().unwrap();
    let backup_dir = tempfile::tempdir().unwrap();

    // Prepare source backup (1 restored song) as both in-memory bytes and desktop ZIP file.
    let mut source = Library::open(source_dir.path()).unwrap();
    let mut restored_score = Score::new_lyric_score();
    restored_score.title = "恢复目标曲".into();
    let restored_entry = source
        .import(PracticePack {
            score: restored_score,
            backing: None,
            audio: None,
        })
        .unwrap();
    let backup_bytes = source.export_backup().unwrap();
    let backup_path = backup_dir.path().join("valid-backup.zip");
    source.export_backup_to_path(&backup_path).unwrap();
    let bad_backup_path = backup_dir.path().join("corrupt-backup.zip");
    std::fs::write(&bad_backup_path, b"not-a-zip").unwrap();

    // Prepare target library with original song + a manual snapshot of original state.
    let mut target = Library::open(target_dir.path()).unwrap();
    let mut orig_score = Score::new_lyric_score();
    orig_score.title = "本机原曲".into();
    let orig_entry = target
        .import(PracticePack {
            score: orig_score,
            backing: None,
            audio: None,
        })
        .unwrap();
    let orig_snapshot = target.create_manual_snapshot().unwrap();
    let lib_mutex = Mutex::new(target);

    // 1. Pre-commit failures across all 3 entrypoints MUST return RESTORE_REJECTED,
    //    never invoke playback cleanup, and leave the target DB untouched.
    let mut cleanup_calls = 0usize;
    let snap_err = restore_snapshot_with_cleanup(
        &lib_mutex,
        |_| {
            cleanup_calls += 1;
            Ok(())
        },
        "invalid-snapshot-id",
        Some(1),
    )
    .unwrap_err();
    assert_eq!(snap_err.code, IpcErrorCode::RestoreRejected);

    let bytes_err = restore_backup_bytes_with_cleanup(
        &lib_mutex,
        |_| {
            cleanup_calls += 1;
            Ok(())
        },
        b"not-a-zip",
        Some(2),
    )
    .unwrap_err();
    assert_eq!(bytes_err.code, IpcErrorCode::RestoreRejected);

    let path_err = restore_backup_path_with_cleanup(
        &lib_mutex,
        |_| {
            cleanup_calls += 1;
            Ok(())
        },
        &bad_backup_path,
        Some(3),
    )
    .unwrap_err();
    assert_eq!(path_err.code, IpcErrorCode::RestoreRejected);
    assert_eq!(cleanup_calls, 0, "pre-commit rejections must never trigger playback cleanup");
    assert!(lib_mutex.lock().unwrap().load(&orig_entry.id).is_ok());

    // 2. DB commit succeeds while playback cleanup FAILS:
    //    ALL THREE entrypoints MUST still return Ok({ committed: true, playbackCleared: false, playbackCleanupWarning: Some(...) })
    //    rather than misreporting DB restore as failed OR silently swallowing the warning!
    let bytes_warn = restore_backup_bytes_with_cleanup(
        &lib_mutex,
        |_| Err("音频输出锁异常".into()),
        &backup_bytes,
        Some(10),
    )
    .expect("backup bytes restore must report committed=true even when playback cleanup fails");
    assert!(bytes_warn.committed);
    assert!(!bytes_warn.playback_cleared);
    assert!(
        bytes_warn
            .playback_cleanup_warning
            .as_deref()
            .is_some_and(|w| w.contains("曲库已恢复") && w.contains("音频输出锁异常")),
        "{:?}",
        bytes_warn.playback_cleanup_warning
    );
    assert_eq!(bytes_warn.summary.songs, 1);
    assert!(lib_mutex.lock().unwrap().load(&restored_entry.id).is_ok());

    let snap_warn = restore_snapshot_with_cleanup(
        &lib_mutex,
        |_| Err("音频输出锁异常".into()),
        &orig_snapshot.id,
        Some(11),
    )
    .expect("snapshot restore must report committed=true even when playback cleanup fails");
    assert!(snap_warn.committed);
    assert!(!snap_warn.playback_cleared);
    assert!(
        snap_warn
            .playback_cleanup_warning
            .as_deref()
            .is_some_and(|w| w.contains("曲库已恢复") && w.contains("音频输出锁异常")),
        "{:?}",
        snap_warn.playback_cleanup_warning
    );
    assert!(lib_mutex.lock().unwrap().load(&orig_entry.id).is_ok());

    let path_warn = restore_backup_path_with_cleanup(
        &lib_mutex,
        |_| Err("音频输出锁异常".into()),
        &backup_path,
        Some(12),
    )
    .expect("desktop path backup restore must report committed=true even when playback cleanup fails");
    assert!(path_warn.committed);
    assert!(!path_warn.playback_cleared);
    assert!(
        path_warn
            .playback_cleanup_warning
            .as_deref()
            .is_some_and(|w| w.contains("曲库已恢复") && w.contains("音频输出锁异常")),
        "{:?}",
        path_warn.playback_cleanup_warning
    );
    assert!(lib_mutex.lock().unwrap().load(&restored_entry.id).is_ok());

    // 3. DB commit succeeds with real BackingState cleanup: playbackCleared=true, warning=None,
    //    active score cleared & activationSeq advanced.
    let backing_state = BackingState::default();
    let loaded = lib_mutex
        .lock()
        .unwrap()
        .load_for_playback(&restored_entry.id)
        .unwrap();
    let _ = super::activate_with_seq(loaded, &backing_state, Some(15)).unwrap();
    assert_eq!(
        backing_state.active_score_snapshot().unwrap().score_id.as_deref(),
        Some(restored_entry.id.as_str())
    );
    let snap_clean = restore_snapshot_with_cleanup(
        &lib_mutex,
        |seq| backing_state.clear_for_library_restore(seq),
        &orig_snapshot.id,
        Some(20),
    )
    .expect("snapshot restore with real BackingState cleanup must succeed");
    assert!(snap_clean.committed);
    assert!(snap_clean.playback_cleared);
    assert_eq!(snap_clean.playback_cleanup_warning, None);
    let active_after = backing_state.active_score_snapshot().unwrap();
    assert_eq!(active_after.score_id, None);
    assert_eq!(active_after.activation_seq, 20);
}
