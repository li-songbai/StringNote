//! P2-2 end-to-end Rust business chain tests (isolated SQLite + real BackingState):
//! 1. Create -> Edit (lyric + UTF-16 chord with BeforeChar) -> Undo -> Redo -> Attach backing ->
//!    Switch song -> Reopen Library from disk -> Reopen original song.
//! 2. Import (.xianpu.zip) -> Export (.xianpu.zip) -> Re-import into isolated Library
//!    (verifying fresh ID, zero overwrite of original song, and byte-exact audio/score equivalence).

use super::{
    edit_score_in_library, import_score_file_from_path, library::open_score_with_seq,
    load_practice_pack_for_export, refresh_active, store_import_with_seq, test_pcm_wav,
    with_library,
};
use crate::backing::BackingState;
use std::{fs, sync::Mutex};
use stringnote_library::{HistoryAction, Library};
use stringnote_score::{BackingMetadata, ChordEdit, PracticePack, Score};

#[test]
fn p22_business_chain_create_edit_undo_attach_backing_switch_and_reopen() {
    let dir = tempfile::tempdir().expect("isolated library dir");
    let wav = test_pcm_wav(2);

    let (song_a_id, song_a_final_rev, song_b_id) = {
        let library = Mutex::new(Library::open(dir.path()).expect("open isolated library"));
        let backing = BackingState::default();

        // 1. Create Song A
        let mut score_a = Score::new_lyric_score();
        score_a.title = "链路曲A".into();
        let created_a = store_import_with_seq(
            PracticePack {
                score: score_a,
                audio: None,
                backing: None,
            },
            &library,
            &backing,
            Some(1),
        )
        .expect("create score A");
        assert!(created_a.activated);
        assert_eq!(created_a.revision, 0);
        assert!(created_a.backing.is_none());

        // 2. Edit lyric + place BeforeChar chord on UTF-16 offset
        let edited_1 = edit_score_in_library(&library, &created_a.id, created_a.revision, |s| {
            s.lines[0].edit_text("海风🎸吹过");
            s.edit_chord(
                0,
                ChordEdit::Set {
                    name: "Am7".into(),
                    position: 4,
                    before_char: true,
                },
            )
        })
        .expect("edit lyric and chord");
        assert_eq!(edited_1.revision, 1);
        assert!(edited_1.history.can_undo);
        assert_eq!(edited_1.score.lines[0].text, "海风🎸吹过");
        assert_eq!(edited_1.score.lines[0].chords[0].position, 4);
        assert!(edited_1.score.lines[0].chords[0].before_char);

        // 3. Undo -> restores original blank lyric line, then Redo -> restores edit
        let (undone, _) = with_library(&library, |lib| {
            lib.move_history_with_backing(&created_a.id, edited_1.revision, HistoryAction::Undo)
        })
        .expect("undo edit");
        assert_eq!(undone.revision, 2);
        assert_eq!(undone.score.lines[0].text, "");
        assert!(undone.score.lines[0].chords.is_empty());
        assert!(undone.history.can_redo);

        let (redone, _) = with_library(&library, |lib| {
            lib.move_history_with_backing(&created_a.id, undone.revision, HistoryAction::Redo)
        })
        .expect("redo edit");
        assert_eq!(redone.revision, 3);
        assert_eq!(redone.score.lines[0].text, "海风🎸吹过");
        assert_eq!(redone.score.lines[0].chords[0].name, "Am7");

        // 4. Attach backing to active Song A and refresh BackingState
        let attached_entry = with_library(&library, |lib| {
            lib.attach_backing(&created_a.id, redone.revision, "chain-a.wav", wav.clone())
        })
        .expect("attach backing");
        let refreshed_a = refresh_active(attached_entry, &backing).expect("refresh active A");
        assert!(refreshed_a.activated);
        assert_eq!(refreshed_a.revision, 4);
        assert_eq!(
            refreshed_a.backing.as_ref().map(|b| b.track_name.as_str()),
            Some("chain-a.wav")
        );

        // 5. Create & switch to Song B
        let mut score_b = Score::new_lyric_score();
        score_b.title = "链路曲B".into();
        let created_b = store_import_with_seq(
            PracticePack {
                score: score_b,
                audio: None,
                backing: None,
            },
            &library,
            &backing,
            Some(2),
        )
        .expect("create and switch to score B");
        assert_eq!(
            backing.active_score_snapshot().unwrap().score_id.as_deref(),
            Some(created_b.id.as_str())
        );

        // 6. Switch back to Song A before closing
        let switched_back =
            open_score_with_seq(&library, &backing, &created_a.id, Some(3)).expect("switch to A");
        assert_eq!(switched_back.id, created_a.id);
        assert_eq!(switched_back.revision, 4);
        assert!(switched_back.backing.is_some());
        assert_eq!(
            backing.active_score_snapshot().unwrap().score_id.as_deref(),
            Some(created_a.id.as_str())
        );

        (created_a.id, refreshed_a.revision, created_b.id)
    };

    // 7. Reopen Library & fresh BackingState from disk (simulates cold app restart)
    let reopened_library = Mutex::new(Library::open(dir.path()).expect("reopen library"));
    let fresh_backing = BackingState::default();
    let reopened_a = open_score_with_seq(&reopened_library, &fresh_backing, &song_a_id, Some(1))
        .expect("reopen A after restart");
    assert_eq!(reopened_a.id, song_a_id);
    assert_eq!(reopened_a.revision, song_a_final_rev);
    assert_eq!(reopened_a.score.title, "链路曲A");
    assert_eq!(reopened_a.score.lines[0].text, "海风🎸吹过");
    assert_eq!(reopened_a.score.lines[0].chords[0].name, "Am7");
    assert_eq!(reopened_a.score.lines[0].chords[0].position, 4);
    assert!(reopened_a.score.lines[0].chords[0].before_char);
    assert_eq!(
        reopened_a.backing.as_ref().map(|b| b.track_name.as_str()),
        Some("chain-a.wav")
    );
    assert_eq!(
        fresh_backing.active_score_snapshot().unwrap().score_id.as_deref(),
        Some(song_a_id.as_str())
    );
    assert_eq!(
        reopened_library
            .lock()
            .unwrap()
            .score_meta(&song_b_id)
            .unwrap()
            .title,
        "链路曲B"
    );
}

#[test]
fn p22_business_chain_import_export_and_reimport_preserves_original_and_semantics() {
    let dir = tempfile::tempdir().expect("isolated dir");
    let library = Mutex::new(Library::open(dir.path()).expect("open library"));
    let backing = BackingState::default();
    let wav = test_pcm_wav(2);

    // 1. Create source .xianpu.zip on disk and import via command-layer file importer
    let mut score = Score::new_lyric_score();
    score.title = "导入导出原曲".into();
    score.lines[0].edit_text("晴空微风");
    score
        .edit_chord(
            0,
            ChordEdit::Set {
                name: "Cmaj7".into(),
                position: 2,
                before_char: true,
            },
        )
        .unwrap();
    let source_pack_path = dir.path().join("source.xianpu.zip");
    let source_bytes = PracticePack {
        score,
        backing: Some(BackingMetadata {
            audio_entry: "audio/source.wav".into(),
            original_file_name: "source.wav".into(),
            base_bpm: 102,
            sync_offset_sec: 0.25,
            loop_a_sec: Some(0.5),
            loop_b_sec: Some(2.5),
            speed_ratio: Some(0.85),
            ..BackingMetadata::default()
        }),
        audio: Some(wav.clone()),
    }
    .into_archive()
    .expect("build source pack");
    fs::write(&source_pack_path, &source_bytes).expect("write source pack");

    let first_import = import_score_file_from_path(&source_pack_path, &library, &backing, Some(1))
        .expect("initial import");
    assert!(first_import.activated);
    assert_eq!(first_import.score.title, "导入导出原曲");

    // 2. Export through lock-free export helper into a second .xianpu.zip file
    let export_entry =
        load_practice_pack_for_export(&library, &first_import.id, first_import.revision)
            .expect("load for export");
    let exported_bytes = export_entry.pack.into_archive().expect("archive export");
    let exported_path = dir.path().join("reexported.xianpu.zip");
    fs::write(&exported_path, &exported_bytes).expect("write exported pack");

    // 3. Re-import the exported archive -> MUST get a fresh ID and never overwrite original
    let second_import = import_score_file_from_path(&exported_path, &library, &backing, Some(2))
        .expect("re-import exported pack");
    assert!(second_import.activated);
    assert_ne!(second_import.id, first_import.id, "re-import must create a distinct score ID");
    assert_eq!(library.lock().unwrap().song_count().unwrap(), 2);

    // 4. Verify content, chord BeforeChar, backing metadata, and audio bytes match identically
    assert_eq!(second_import.score.title, "导入导出原曲");
    assert_eq!(second_import.score.lines[0].text, "晴空微风");
    assert_eq!(second_import.score.lines[0].chords[0].name, "Cmaj7");
    assert_eq!(second_import.score.lines[0].chords[0].position, 2);
    assert!(second_import.score.lines[0].chords[0].before_char);
    let b1 = first_import.backing.expect("first backing");
    let b2 = second_import.backing.expect("second backing");
    assert_eq!(b2.bpm, b1.bpm);
    assert_eq!(b2.sync_offset, b1.sync_offset);
    assert_eq!((b2.loop_a, b2.loop_b), (b1.loop_a, b1.loop_b));
    assert_eq!(b2.speed_ratio, b1.speed_ratio);

    let loaded_second = library.lock().unwrap().load(&second_import.id).unwrap();
    assert_eq!(loaded_second.pack.audio.as_deref(), Some(wav.as_slice()));
    assert_eq!(
        backing.active_score_snapshot().unwrap().score_id.as_deref(),
        Some(second_import.id.as_str())
    );
}
