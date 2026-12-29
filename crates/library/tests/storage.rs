use rusqlite::{Connection, params};
use std::fs;
use stringnote_library::{DeckBackingSettings, HistoryAction, Library};
use stringnote_score::{
    BackingMetadata, ChordEdit, LyricStructureEdit, PartSource, PracticePack, Score, ScoreHeaderEdit, TabEdit,
    decode_json, score_chord_voicings,
};

#[test]
fn real_library_count_is_not_capped_by_search_result_limit() {
    let dir = tempfile::tempdir().unwrap();
    let mut library = Library::open(dir.path()).unwrap();
    let songs = (0..205)
        .map(|n| serde_json::json!({"Id": format!("number-{n}"), "Title": format!("Song {n:03}")}))
        .collect::<Vec<_>>();
    let json = serde_json::to_vec(&serde_json::json!({"Songs": songs})).unwrap();
    assert_eq!(library.import_legacy_json(&json).unwrap().added, 205);
    let visible = library.search("").unwrap();
    assert_eq!(visible.len(), 200);
    assert_eq!(library.song_count().unwrap(), 205);
    assert_eq!(library.recent_scores_for_listening(usize::MAX).unwrap().len(), 32);

    // UX-14: Stepping across the 200th song boundary works without being truncated by search's 200-row cap.
    let at_200 = library
        .song_navigation(
            Some(&visible[199].id),
            "",
            false,
            false,
            None,
            stringnote_library::LibrarySort::Recent,
        )
        .unwrap();
    assert_eq!(at_200.total, 205);
    assert_eq!(at_200.position, Some(200));
    assert!(at_200.prev_id.is_some());
    let song_201_id = at_200.next_id.clone().expect("200th song should step into 201st song");
    assert_eq!(at_200.next_title.as_deref(), Some("Song 004"));

    let at_201 = library
        .song_navigation(
            Some(&song_201_id),
            "",
            false,
            false,
            None,
            stringnote_library::LibrarySort::Recent,
        )
        .unwrap();
    assert_eq!(at_201.total, 205);
    assert_eq!(at_201.position, Some(201));
    assert_eq!(at_201.prev_id.as_deref(), Some(visible[199].id.as_str()));
    assert!(at_201.next_id.is_some());

    // Single search match & outside-filter song report accurate totals and boundaries.
    let single = library
        .song_navigation(
            Some(&song_201_id),
            "Song 004",
            false,
            false,
            None,
            stringnote_library::LibrarySort::Recent,
        )
        .unwrap();
    assert_eq!(single.total, 1);
    assert_eq!(single.position, Some(1));
    assert_eq!(single.prev_id, None);
    assert_eq!(single.next_id, None);

    let outside = library
        .song_navigation(
            Some(&visible[0].id),
            "Song 004",
            false,
            false,
            None,
            stringnote_library::LibrarySort::Recent,
        )
        .unwrap();
    assert_eq!(outside.total, 1);
    assert_eq!(outside.position, None);
    assert_eq!(outside.prev_id, None);
    assert_eq!(outside.next_id, None);

    // UX-08: score_meta exposes artist/category/has_backing for non-current song management without opening.
    let meta = library.score_meta(&song_201_id).unwrap();
    assert_eq!(meta.title, "Song 004");
    assert!(!meta.has_backing);
}

#[test]
fn score_preview_does_not_need_the_backing_audio_file() {
    let dir = tempfile::tempdir().unwrap();
    let mut library = Library::open(dir.path()).unwrap();
    let entry = library.import(pack()).unwrap();
    fs::remove_file(entry.audio_path.as_ref().unwrap()).unwrap();
    assert!(library.load(&entry.id).is_err());
    assert_eq!(library.recent_scores_for_listening(1).unwrap().len(), 1);
}

#[test]
fn legacy_notebook_reads_wpf_json_and_sqlite_without_touching_the_source() {
    use stringnote_library::read_legacy_theory_notes;

    let json = r#"{"Songs":[],"TheoryNotes":[{"Id":"x","Title":"CAGED","Content":"原笔记","ShowCaged":true}]}"#;
    let cards = read_legacy_theory_notes(json.as_bytes()).unwrap();
    assert_eq!(cards[0]["Content"], "原笔记");
    assert!(read_legacy_theory_notes(br#"{"Songs":[]}"#).unwrap().is_empty());

    let temp = tempfile::tempdir().unwrap();
    let path = temp.path().join("export.db");
    let source = Connection::open(&path).unwrap();
    source.execute_batch(
        "CREATE TABLE theory_notes (id TEXT, title TEXT, tag TEXT, content TEXT, tonic_pitch INTEGER,
          scale_id TEXT, tuning_id TEXT, capo INTEGER, flags_json TEXT, updated_at TEXT);",
    ).unwrap();
    source.execute(
        "INSERT INTO theory_notes VALUES ('n1','3NPS','自定义','笔记',7,'major','drop_d',2,?1,'2026-12-01')",
        [r#"{"ShowThreeNps":true,"ActiveThreeNpsPosition":2}"#],
    ).unwrap();
    drop(source);
    let bytes = fs::read(&path).unwrap();
    let cards = read_legacy_theory_notes(&bytes).unwrap();
    assert_eq!(cards[0]["TuningId"], "drop_d");
    assert_eq!(cards[0]["ActiveThreeNpsPosition"], 2);
    assert_eq!(cards[0]["ShowThreeNps"], true);
    assert_eq!(fs::read(path).unwrap(), bytes);
}

#[test]
fn restores_notebook_without_overwriting_local_edits_or_losing_cards() {
    use stringnote_library::NotebookCard;
    fn card(id: &str, body: &str) -> NotebookCard {
        NotebookCard {
            id: id.into(), title: "指板笔记".into(), tag: "CAGED".into(), body: body.into(), summary: "D 调".into(),
            snapshot: serde_json::json!({"root": 2, "capo": 2, "layer": "caged"}),
        }
    }
    let source_dir = tempfile::tempdir().unwrap();
    let mut source = Library::open(source_dir.path()).unwrap();
    source.save_theory_notebook(&[card("shared", "备份旧内容"), card("from-backup", "原始笔记")]).unwrap();
    let backup = source.export_backup().unwrap();
    let target_dir = tempfile::tempdir().unwrap();
    let mut target = Library::open(target_dir.path()).unwrap();
    target.save_theory_notebook(&[card("shared", "本机更新"), card("local-only", "本机笔记")]).unwrap();
    assert_eq!(target.restore_backup(&backup).unwrap().notebook_cards, 3);
    let cards = target.theory_notebook().unwrap();
    assert_eq!(cards.iter().find(|card| card.id == "shared").unwrap().body, "本机更新");
    assert_eq!(cards.iter().find(|card| card.id == "from-backup").unwrap().snapshot["capo"], 2);
    assert_eq!(target.restore_backup(&backup).unwrap().notebook_cards, 3);
    let fresh = tempfile::tempdir().unwrap();
    let mut fresh = Library::open(fresh.path()).unwrap();
    assert_eq!(fresh.restore_backup(&backup).unwrap().notebook_cards, 2);
    assert!(fresh.theory_notebook().unwrap().iter().any(|card| card.body == "原始笔记"));
}

#[test]
fn reads_legacy_drill_history_without_importing_songs() {
    use stringnote_library::read_legacy_drill_log;
    let book = br#"{"DrillBpmHistory":{"u1":[{"RecordedAt":"2026-12-08T11:00:00+08:00","Bpm":96}]},
                   "DrillBestBpms":{"u1":104},"WorkoutLogs":[{"DateKey":"2026-12-08","Minutes":18,"CompletedDrills":4}]}"#;
    let json = serde_json::to_value(read_legacy_drill_log(book).unwrap()).unwrap();
    assert_eq!(json["speeds"][0]["recordedAt"], "2026-12-08T11:00:00+08:00");
    assert_eq!(json["bests"][0]["bpm"], 104);
    assert_eq!(json["days"][0]["minutes"], 18);
    let temp = tempfile::tempdir().unwrap();
    let path = temp.path().join("wpf-history.db");
    let source = Connection::open(&path).unwrap();
    source.execute_batch(
        "CREATE TABLE drill_bpm_history (id INTEGER, drill_id TEXT, recorded_at TEXT, bpm INTEGER);
         CREATE TABLE drill_best_bpms (drill_id TEXT, best_bpm INTEGER);
         CREATE TABLE workout_logs (date_key TEXT, minutes INTEGER, completed_drills INTEGER);
         INSERT INTO drill_bpm_history VALUES (1, 'u1', '2026-12-08T11:00:00+08:00', 96);
         INSERT INTO drill_best_bpms VALUES ('u1', 104);
         INSERT INTO workout_logs VALUES ('2026-12-08', 18, 4);",
    ).unwrap();
    drop(source);
    let bytes = fs::read(&path).unwrap();
    assert_eq!(serde_json::to_value(read_legacy_drill_log(&bytes).unwrap()).unwrap(), json);
    assert_eq!(fs::read(path).unwrap(), bytes);
}

#[test]
fn restores_drill_history_without_double_counting_or_clearing_local_days() {
    use stringnote_library::DrillProgress;
    let source_dir = tempfile::tempdir().unwrap();
    let mut source = Library::open(source_dir.path()).unwrap();
    let snapshot = serde_json::json!({
        "sessions": [{"date":"2026-12-10","presetId":"u1","title":"热身","bpm":96,"seconds":40,"kind":"session","recordedAt":"2026-12-10T09:00:00Z"}],
        "legacy": {"speeds": [{"presetId":"u1","bpm":70,"recordedAt":"2026-12-10T09:00:00+08:00"}],
          "bests":[{"presetId":"u1","bpm":98}],"days":[{"date":"2026-12-10","minutes":6,"completedDrills":2}]}
    });
    let old: DrillProgress = serde_json::from_value(snapshot.clone()).unwrap();
    source.merge_drill_progress(old).unwrap();
    let backup = source.export_backup().unwrap();
    let destination_dir = tempfile::tempdir().unwrap();
    let mut target = Library::open(destination_dir.path()).unwrap();
    let mut local = snapshot.clone();
    local["sessions"].as_array_mut().unwrap().push(serde_json::json!({
        "date":"2026-12-11","presetId":"u1","title":"热身","bpm":100,"seconds":60,"recordedAt":"2026-12-11T09:00:00Z"
    }));
    local["legacy"]["bests"][0]["bpm"] = 110.into();
    local["legacy"]["days"][0]["minutes"] = 12.into();
    target.merge_drill_progress(serde_json::from_value(local).unwrap()).unwrap();
    for _ in 0..2 {
        assert_eq!(target.restore_backup(&backup).unwrap().drill_records, 5);
    }
    let final_log = serde_json::to_value(target.drill_progress().unwrap()).unwrap();
    assert_eq!(final_log["sessions"].as_array().unwrap().len(), 2);
    assert_eq!(final_log["legacy"]["bests"][0]["bpm"], 110);
    assert_eq!(final_log["legacy"]["days"][0]["minutes"], 12);
    let no_history_dir = tempfile::tempdir().unwrap();
    let no_history = Library::open(no_history_dir.path()).unwrap().export_backup().unwrap();
    assert_eq!(target.restore_backup(&no_history).unwrap().drill_records, 5);
}

#[test]
fn restores_standalone_real_songs_and_keeps_local_loop_metadata() {
    use stringnote_library::RealSongSettings;
    let source_dir = tempfile::tempdir().unwrap();
    let mut source = Library::open(source_dir.path()).unwrap();
    let settings = RealSongSettings { a: Some(1.0), b: Some(4.0), speed: Some(0.85), root: Some(7), ..Default::default() };
    let (shared, first) = source.add_real_song_track("同一首.mp3", "audio/mpeg", 3, settings.clone(), b"test-audio-one").unwrap();
    assert!(first);
    assert!(!source.add_real_song_track("重复导入.mp3", "audio/mpeg", 4, Default::default(), b"test-audio-one").unwrap().1);
    let (from_backup, _) = source.add_real_song_track("另一首.mp3", "audio/mpeg", 3, Default::default(), b"test-audio-two").unwrap();
    let bytes = source.export_backup().unwrap();
    let target_dir = tempfile::tempdir().unwrap();
    let mut target = Library::open(target_dir.path()).unwrap();
    let local_settings = RealSongSettings { a: Some(2.0), b: Some(6.0), ..settings };
    target.add_real_song_track("本机副歌.mp3", "audio/mpeg", 5, local_settings, b"test-audio-one").unwrap();
    let (local_only, _) = target.add_real_song_track("本机独有.mp3", "audio/mpeg", 6, Default::default(), b"test-audio-three").unwrap();
    for _ in 0..2 {
        assert_eq!(target.restore_backup(&bytes).unwrap().real_songs, 3);
    }
    let songs = target.real_song_tracks().unwrap();
    let kept = songs.iter().find(|track| track.id == shared).unwrap();
    assert_eq!(kept.name, "本机副歌.mp3");
    assert_eq!((kept.settings.a, kept.settings.b), (Some(2.0), Some(6.0)));
    assert_eq!(target.real_song_audio(&from_backup).unwrap().as_slice(), b"test-audio-two");
    assert_eq!(target.real_song_audio(&local_only).unwrap().as_slice(), b"test-audio-three");
    target.remove_real_song_track(&local_only).unwrap();
    assert!(target.real_song_audio(&local_only).is_err());
    assert_eq!(target.real_song_audio(&shared).unwrap().as_slice(), b"test-audio-one");
}

fn pack() -> PracticePack {
    PracticePack {
        score: decode_json(r#"{"Title":"山海之间","Artist":"陈旧","Category":"指弹","Lines":[{"Text":"今晚的风","AltLyrics":["秋天"],"Chords":[{"Name":"Am","Position":1}]}]}"#.as_bytes()).unwrap(),
        backing: Some(BackingMetadata { base_bpm: 120, ..BackingMetadata::default() }),
        audio: Some(b"RIFF\x00\x00\x00\x00WAVE".to_vec()),
    }
}

#[test]
fn custom_category_changes_are_atomic_and_keep_songs_and_audio() {
    let temp = tempfile::tempdir().unwrap();
    let mut store = Library::open(temp.path()).unwrap();
    let mut source = pack();
    source.score.set_category("演出").unwrap();
    let a = store.import(source).unwrap();
    let mut source = pack();
    source.score.set_category("演出").unwrap();
    let b = store.import(source).unwrap();
    store.import(pack()).unwrap();
    let mut occupied = pack();
    occupied.score.set_category("已有分类").unwrap();
    store.import(occupied).unwrap();
    assert!(
        store
            .change_category("演出", Some("已有分类"), None)
            .is_err()
    );
    assert!(store.change_category("演出", Some("指弹"), None).is_err());
    assert_eq!(
        store
            .search_filtered("", false, Some("演出"))
            .unwrap()
            .len(),
        2
    );
    let renamed = store
        .change_category("演出", Some("巡演"), Some(&a.id))
        .unwrap();
    assert_eq!(renamed.affected, 2);
    assert_eq!(renamed.current.unwrap().score.category(), "巡演");
    let removed = store.change_category("巡演", None, Some(&a.id)).unwrap();
    assert_eq!(removed.affected, 2);
    let current = removed.current.unwrap();
    assert_eq!(current.score.category(), "弹唱");
    assert!(!store.categories().unwrap().contains(&"巡演".into()));
    assert_eq!(store.load(&b.id).unwrap().pack.audio, b.pack.audio);
    assert!(store.change_category("弹唱", None, None).is_err());
    let undone = store
        .move_history(&a.id, current.revision, HistoryAction::Undo)
        .unwrap();
    assert_eq!(undone.score.category(), "巡演");
}

#[test]
fn automatic_segmentation_is_undoable_in_the_library() {
    let temp = tempfile::tempdir().unwrap();
    let mut store = Library::open(temp.path()).unwrap();
    let mut input = pack();
    input.score.lines = decode_json::<Score>(
        br#"{"Lines":[{"Text":"start"},{"Text":"repeat"},
        {"Text":"the refrain"},{"Text":"bridge"},{"Text":"repeat"},{"Text":"the refrain"}]}"#,
    )
    .unwrap()
    .lines;
    let song = store.import(input).unwrap();
    let edited = store
        .edit(&song.id, song.revision, |score| {
            score.edit_lyric_structure(LyricStructureEdit::AutoSegment)
        })
        .unwrap();
    assert!(edited.history.can_undo);
    let json = serde_json::to_value(&edited.score).unwrap();
    assert_eq!(json["Lines"][1]["PartTitle"], "副歌");
    let undone = store
        .move_history(&song.id, edited.revision, HistoryAction::Undo)
        .unwrap();
    assert_eq!(undone.score.lines, song.pack.score.lines);
}

#[test]
fn repeated_chorus_fold_survives_undo_reopen_and_legacy_export() {
    let temp = tempfile::tempdir().unwrap();
    let mut store = Library::open(temp.path()).unwrap();
    let mut input = pack();
    input.score = decode_json(
        r#"{"Bpm":120,"Lines":[
          {"Text":"一起唱","PartTitle":"副歌","Chords":[{"Name":"C","Position":1}]},
          {"Text":"到天亮","AltLyrics":["到清晨"]},
          {"Text":"过门","PartTitle":"桥段"},
          {"Text":"一起唱","PartTitle":"副歌再现","Chords":[{"Name":"C","Position":1}]},
          {"Text":"到天亮","AltLyrics":["到清晨"]},
          {"Text":"结束","PartTitle":"尾声"}],
          "TabSections":[{"Kind":"Interlude","InsertAfterLineIndex":5}]}"#.as_bytes(),
    ).unwrap();
    let song = store.import(input).unwrap();
    let fold = || LyricStructureEdit::FoldDuplicatePart { source: 0, duplicate: 3 };
    let copy_score = || serde_json::from_value::<Score>(serde_json::to_value(&song.pack.score).unwrap()).unwrap();
    let mut different = copy_score();
    different.lines[3].chords[0].name = "G".into();
    let original = serde_json::to_value(&different).unwrap();
    assert!(different.edit_lyric_structure(fold()).is_err());
    assert_eq!(serde_json::to_value(&different).unwrap(), original);
    let mut interlude = copy_score();
    interlude.tab_sections[0] = serde_json::from_str(r#"{"Kind":"Interlude","InsertAfterLineIndex":3}"#).unwrap();
    assert!(interlude.edit_lyric_structure(fold()).is_err());
    let folded = store.edit(&song.id, song.revision, |score| score.edit_lyric_structure(fold())).unwrap();
    assert_eq!(folded.score.lines.len(), 5);
    assert_eq!(folded.score.lines[3].text, "→ 反复 [副歌]");
    assert_eq!(folded.score.lines[..3], song.pack.score.lines[..3]);
    assert_eq!(serde_json::to_value(&folded.score.tab_sections[0]).unwrap()["InsertAfterLineIndex"], 4);
    let undone = store.move_history(&song.id, folded.revision, HistoryAction::Undo).unwrap();
    assert_eq!(undone.score, song.pack.score);
    let redone = store.move_history(&song.id, undone.revision, HistoryAction::Redo).unwrap();
    assert_eq!(redone.score, folded.score);
    drop(store);
    let store = Library::open(temp.path()).unwrap();
    let reopened = store.load(&song.id).unwrap();
    assert_eq!(reopened.pack.score, folded.score);
    let encoded = store.export_score(&song.id, reopened.revision).unwrap();
    let exported: serde_json::Value = serde_json::from_str(&encoded).unwrap();
    assert_eq!(exported["Lines"][3]["IsReferenceLine"], true);
    let imported: Score = decode_json(encoded.as_bytes()).unwrap();
    assert_eq!(imported, folded.score);
    let archive = reopened.pack.into_archive().unwrap();
    let imported_pack = PracticePack::read(std::io::Cursor::new(archive)).unwrap();
    assert_eq!(imported_pack.score, folded.score);
}

#[test]
fn palette_chord_and_voicing_optimization_persist_with_undo() {
    let temp = tempfile::tempdir().unwrap();
    let mut store = Library::open(temp.path()).unwrap();
    let song = store.import(pack()).unwrap();
    let added = store
        .edit(&song.id, song.revision, |score| {
            score.add_palette_chord(stringnote_score::CustomPaletteChord {
                key: "C".into(),
                name: "Cadd9".into(),
                frets: Some([None, Some(3), Some(2), Some(0), Some(3), Some(3)]),
            })
        })
        .unwrap();
    let placed = store
        .edit(&song.id, added.revision, |score| {
            score.edit_chord(
                0,
                ChordEdit::Set {
                    name: "Cadd9".into(),
                    position: 0,
                    before_char: false,
                },
            )
        })
        .unwrap();
    assert_eq!(placed.score.lines[0].chords[0].shape_id, "custom:C:Cadd9");
    let optimized = store
        .edit(&song.id, placed.revision, |score| {
            score.optimize_chord_voicings();
            Ok(())
        })
        .unwrap();
    assert_eq!(
        optimized.score.lines[0].chords[0].shape_id,
        "custom:C:Cadd9"
    );
    assert!(!optimized.score.lines[0].chords[1].shape_id.is_empty());
    let exported: serde_json::Value =
        serde_json::from_str(&store.export_score(&song.id, optimized.revision).unwrap()).unwrap();
    assert_eq!(
        exported["CustomChordPalette"][0]["frets"],
        serde_json::json!([null, 3, 2, 0, 3, 3])
    );
    let undone = store
        .move_history(&song.id, optimized.revision, HistoryAction::Undo)
        .unwrap();
    assert!(undone.score.lines[0].chords[1].shape_id.is_empty());
}

#[test]
fn persists_legacy_score_column_mode_with_undo() {
    let temp = tempfile::tempdir().unwrap();
    let mut store = Library::open(temp.path()).unwrap();
    let song = store.import(pack()).unwrap();
    let one = store
        .edit(&song.id, song.revision, |score| score.set_column_mode(1))
        .unwrap();
    let two = store
        .edit(&song.id, one.revision, |score| score.set_column_mode(2))
        .unwrap();
    assert!(
        store
            .edit(&song.id, two.revision, |score| score.set_column_mode(3))
            .is_err()
    );
    let json: serde_json::Value =
        serde_json::from_str(&store.export_score(&song.id, two.revision).unwrap()).unwrap();
    assert_eq!(json["ColumnMode"], 2);
    let undone = store
        .move_history(&song.id, two.revision, HistoryAction::Undo)
        .unwrap();
    assert_eq!(serde_json::to_value(undone.score).unwrap()["ColumnMode"], 1);
}

#[test]
fn score_header_edits_persist_and_undo_without_transposing_the_score() {
    let temp = tempfile::tempdir().unwrap();
    let mut store = Library::open(temp.path()).unwrap();
    let song = store.import(pack()).unwrap();
    let mut revision = song.revision;
    for edit in [
        ScoreHeaderEdit::OriginalKey {
            value: "E♭".into()
        },
        ScoreHeaderEdit::SelectedKey { value: "Cm".into() },
        ScoreHeaderEdit::Capo { fret: 3 },
        ScoreHeaderEdit::Bpm { value: 104 },
    ] {
        revision = store
            .edit(&song.id, revision, |score| score.edit_header(edit))
            .unwrap()
            .revision;
    }
    assert!(
        store
            .edit(&song.id, revision, |score| score
                .edit_header(ScoreHeaderEdit::Bpm { value: 241 }))
            .is_err()
    );
    drop(store);
    let mut store = Library::open(temp.path()).unwrap();
    let exported: serde_json::Value =
        serde_json::from_str(&store.export_score(&song.id, revision).unwrap()).unwrap();
    assert_eq!(exported["OriginalKey"], "Eb");
    assert_eq!(exported["SelectedKey"], "Cm");
    assert_eq!(exported["Capo"], "3");
    assert_eq!(exported["Bpm"], 104);
    assert_eq!(exported["Lines"][0]["Chords"][0]["Name"], "Am");
    let undo = store
        .move_history(&song.id, revision, HistoryAction::Undo)
        .unwrap();
    let undone: serde_json::Value = serde_json::to_value(undo.score).unwrap();
    assert!(undone.get("Bpm").is_none());
    assert_eq!(undone["Capo"], "3");
}

#[test]
fn legacy_json_library_imports_all_songs_without_duplicates_or_partial_writes() {
    let temp = tempfile::tempdir().unwrap();
    let mut store = Library::open(temp.path()).unwrap();
    let backup = r#"{"Categories":["旧分类"],"Songs":[
        {"Id":"old-a","Title":"旧曲第一首","Category":"旧分类","Lines":[{"Text":"原有歌词","Chords":[{"Name":"C","Position":1}]}]},
        {"Title":"没有旧识别码的曲谱","TabSections":[{"Bars":[{"Notes":[{"StringIndex":1,"Fret":"3"}]}]}]}
    ]}"#.as_bytes();
    let imported = store.import_legacy_json(backup).unwrap();
    assert_eq!((imported.added, imported.skipped), (2, 0));
    let first = store.load(&imported.first_added_id.unwrap()).unwrap();
    assert_eq!(first.pack.score.lines[0].chords[0].position, 1);
    let repeated = store.import_legacy_json(backup).unwrap();
    assert_eq!((repeated.added, repeated.skipped), (0, 2));
    let broken = br#"{"Songs":[{"Title":"partial"},{"Title":27}]}"#;
    assert!(store.import_legacy_json(broken).is_err());
    assert!(store.search("partial").unwrap().is_empty());
}

#[test]
fn library_row_duplicate_and_delete_keep_shared_audio_and_search_consistent() {
    let temp = tempfile::tempdir().unwrap();
    let mut store = Library::open(temp.path()).unwrap();
    let original = store.import(pack()).unwrap();
    let edited = store
        .edit(&original.id, original.revision, |score| {
            score.lines[0].edit_text("独立曲谱测试");
            Ok(())
        })
        .unwrap();
    assert!(
        store
            .duplicate_score(&original.id, original.revision)
            .is_err()
    );
    let copy = store
        .duplicate_score(&original.id, edited.revision)
        .unwrap();
    assert_ne!(copy.id, original.id);
    assert_eq!(copy.pack.score.title, "山海之间（副本）");
    assert_eq!(copy.audio_path, original.audio_path);
    assert!(!copy.history.can_undo);
    assert_eq!(store.search("独立曲谱").unwrap().len(), 2);
    assert!(store.delete_score(&original.id, original.revision).is_err());
    store.delete_score(&original.id, edited.revision).unwrap();
    assert_eq!(store.search("独立曲谱").unwrap()[0].id, copy.id);
    assert!(store.load(&original.id).is_err());
    assert!(store.load(&copy.id).unwrap().pack.audio.is_some());
}

#[test]
fn persists_voicing_switches_and_undoes_inline_split() {
    let temp = tempfile::tempdir().unwrap();
    let mut store = Library::open(temp.path()).unwrap();
    let score = decode_json(r#"{"Title":"断句","Lines":[
        {"Text":"夜😀  有风","AltLyrics":["月亮  星光"],"PartTitle":"主歌","Chords":[{"Name":"C","Position":1},{"Name":"C","Position":5}]},
        {"Text":"第二句","Chords":[{"Name":"C","Position":0}]}
        ],"TabSections":[{"Kind":"Interlude","InsertAfterLineIndex":0}]}"#.as_bytes()).unwrap();
    let song = store
        .import(PracticePack {
            score,
            backing: None,
            audio: None,
        })
        .unwrap();
    let choices = score_chord_voicings("C");
    assert!(choices.len() >= 2);
    let alternate = &choices[1];
    let edit = |all| ChordEdit::SetVoicing {
        chord_index: 0,
        shape_id: alternate.id.clone(),
        all,
    };
    let one = store
        .edit(&song.id, song.revision, |score| {
            score.set_chord_presentation("first-diagram", true)?;
            score.edit_chord(0, edit(false))
        })
        .unwrap();
    assert_eq!(one.score.lines[0].chords[0].shape_id, alternate.id);
    assert_ne!(one.score.lines[0].chords[1].shape_id, alternate.id);
    assert_ne!(one.score.lines[1].chords[0].shape_id, alternate.id);
    let all = store
        .edit(&song.id, one.revision, |score| {
            score.edit_chord(0, edit(true))
        })
        .unwrap();
    assert!(
        all.score
            .lines
            .iter()
            .flat_map(|line| &line.chords)
            .all(|chord| chord.shape_id == alternate.id)
    );
    let split = |position| LyricStructureEdit::Split {
        index: 0,
        text: "长夜😀  有风".into(),
        position,
    };
    assert!(
        store
            .edit(&song.id, all.revision, |score| score
                .edit_lyric_structure(split(3)))
            .is_err()
    );
    let next = store
        .edit(&song.id, all.revision, |score| {
            score.edit_lyric_structure(split(4))
        })
        .unwrap();
    assert_eq!(next.score.lines[0].text, "长夜😀");
    assert_eq!(next.score.lines[0].chords[0].position, 2);
    assert_eq!(next.score.lines[1].text, "有风");
    assert_eq!(next.score.lines[1].chords[0].position, 0);
    assert_eq!(next.score.lines[1].chords[0].shape_id, alternate.id);
    assert_eq!(
        next.score
            .lines
            .iter()
            .map(|line| line.alt_lyrics.clone())
            .collect::<Vec<_>>(),
        [vec!["月亮  星".to_owned()], vec!["光".to_owned()], vec![]]
    );
    assert_eq!(
        serde_json::to_value(&next.score.tab_sections[0]).unwrap()["InsertAfterLineIndex"],
        1
    );
    drop(store);
    let mut store = Library::open(temp.path()).unwrap();
    let reopened = store.load(&song.id).unwrap();
    assert_eq!(reopened.pack.score.lines, next.score.lines);
    let json: serde_json::Value =
        serde_json::from_str(&store.export_score(&song.id, reopened.revision).unwrap()).unwrap();
    assert_eq!(json["ChordDisplayMode"], "first-diagram");
    assert_eq!(json["ShowChordGuide"], true);
    let undone = store
        .move_history(&song.id, next.revision, HistoryAction::Undo)
        .unwrap();
    assert_eq!(undone.score.lines, all.score.lines);
}

#[test]
fn imports_legacy_tab_fragment_and_preserves_destination_identity() {
    let temp = tempfile::tempdir().unwrap();
    let mut store = Library::open(temp.path()).unwrap();
    let mut input = pack();
    input.score = decode_json(br#"{"Lines":[{"Text":"anchor"}],"TabSections":[
        {"Id":"destination","Title":"Existing","Kind":1,"InsertAfterLineIndex":0,"CapoFretOverride":2,"Bars":[{"Notes":[{"Fret":"3"}]}]}]}"#).unwrap();
    let song = store.import(input).unwrap();
    let edited = store.edit(&song.id, song.revision, |score| score.edit_tab(TabEdit::ImportFragment {
        section: 0,
        text: r#"{"Id":"other","Title":"Source","Kind":2,"TimeSignature":"6/8",
          "OpenStringMidi":[38,45,50,55,59,64],"ShowRhythmStems":false,"ColumnsPerBar":12,
          "Bars":[{"Notes":[{"Fret":"12","GraceFret":"10"}],"Marker":"A","RepeatEnd":true}]}"#.into(),
    })).unwrap();
    let structured = serde_json::to_value(&edited.score).unwrap();
    let track = &structured["TabSections"][0];
    assert_eq!(track["Id"], "destination");
    assert_eq!(track["Title"], "Existing");
    assert_eq!(track["Kind"], 1);
    assert_eq!(track["InsertAfterLineIndex"], 0);
    assert_eq!(track["CapoFretOverride"], 2);
    assert_eq!(track["ColumnsPerBar"], 12);
    assert_eq!(track["TimeSignature"], "6/8");
    assert_eq!(track["OpenStringMidi"][0], 38);
    assert_eq!(track["ShowRhythmStems"], false);
    assert_eq!(track["Bars"][0]["Notes"][0]["GraceFret"], "10");
    assert!(store.edit(&song.id, edited.revision, |score| score.edit_tab(TabEdit::ImportFragment {
        section: 0, text: r#"{"Title":"whole score","Lines":[]}"#.into()
    })).is_err());
    let inherited = store.edit(&song.id, edited.revision, |score| score.edit_tab(TabEdit::ImportFragment {
        section: 0, text: r#"{"CapoFretOverride":null,"Bars":[{"Notes":[{"Fret":"0"}]}]}"#.into(),
    })).unwrap();
    let inherited_section = serde_json::to_value(&inherited.score.tab_sections[0]).unwrap();
    assert!(inherited_section.get("CapoFretOverride").is_none());
    assert_eq!(inherited_section["Id"], "destination");
    let restored_override = store.move_history(&song.id, inherited.revision, HistoryAction::Undo).unwrap();
    assert_eq!(restored_override.score, edited.score);
    let undone = store.move_history(&song.id, restored_override.revision, HistoryAction::Undo).unwrap();
    assert_eq!(undone.score, song.pack.score);
}

#[test]
fn imports_ascii_tab_as_one_undoable_change_without_dropping_close_notes() {
    let temp = tempfile::tempdir().unwrap();
    let mut store = Library::open(temp.path()).unwrap();
    let mut input = pack();
    input.score = decode_json(br#"{"TabSections":[{"Title":"Solo","ColumnsPerBar":4,"Bars":[{"Notes":[{"Fret":"3"}]}]}]}"#).unwrap();
    let song = store.import(input).unwrap();
    let ascii = "e|12h14--|---|5b7r5-|\nB|---<7>-|---|(12)--|\nG|3------|---|---9~-|\nD|-------|---|------|\nA|-------|---|------|\nE|---x---|---|------|";
    let edited = store.edit(&song.id, song.revision, |score| {
        score.edit_tab(TabEdit::ImportAscii { section: 0, text: ascii.into() })
    }).unwrap();
    let json = serde_json::to_value(&edited.score).unwrap();
    assert_eq!(json["TabSections"][0]["Title"], "Solo");
    let bars = json["TabSections"][0]["Bars"].as_array().unwrap();
    assert_eq!(bars.len(), 3);
    assert_eq!(bars[0]["Notes"][0]["Fret"], "12");
    assert_eq!(bars[0]["Notes"][0]["LinkToNext"], "HammerOn");
    assert_eq!(bars[0]["Notes"][1]["Fret"], "14");
    assert_ne!(bars[0]["Notes"][0]["Column"], bars[0]["Notes"][1]["Column"]);
    assert_eq!(bars[0]["Notes"][2]["Technique"], "NaturalHarmonic");
    assert_eq!(bars[0]["Notes"][0]["Column"], bars[0]["Notes"][3]["Column"]);
    assert!(bars[1]["Notes"].as_array().unwrap().is_empty());
    assert_eq!(bars[2]["Notes"][0]["BendCurve"][1]["Semitones"], 2);
    assert_eq!(bars[2]["Notes"][0]["BendCurve"][2]["Semitones"], 0);
    assert!(store.edit(&song.id, edited.revision, |score| {
        score.edit_tab(TabEdit::ImportAscii { section: 0, text: "e|---|".into() })
    }).is_err());
    let undone = store.move_history(&song.id, edited.revision, HistoryAction::Undo).unwrap();
    assert_eq!(undone.score, song.pack.score);
}

#[test]
fn shifts_tab_slots_across_measures_and_undoes_the_added_measure() {
    let temp = tempfile::tempdir().unwrap();
    let mut store = Library::open(temp.path()).unwrap();
    let mut input = pack();
    input.score = decode_json(br#"{"TabSections":[{"ColumnsPerBar":4,"Bars":[
      {"ColumnCount":4,"Marker":"A","Notes":[{"Column":3,"StringIndex":1,"Fret":"12","GraceFret":"10"}],
       "ColumnMetas":[{"Column":3,"Strum":"Down"}],"ChordMarks":[{"Column":3,"Text":"C"}]},
      {"ColumnCount":2,"Marker":"B","Notes":[{"Column":1,"Fret":"7"}]}]}]}"#).unwrap();
    let song = store.import(input).unwrap();
    let insert = store.edit(&song.id, song.revision, |score| {
        score.edit_tab(TabEdit::ShiftSlot { section: 0, bar: 0, column: 3, insert: true })
    }).unwrap();
    let bars = &insert.score.tab_sections[0].bars;
    assert_eq!(bars.len(), 3);
    assert!(bars[0].notes.is_empty());
    let second = serde_json::to_value(&bars[1]).unwrap();
    assert_eq!(second["Marker"], "B");
    assert_eq!(second["Notes"][0]["Column"], 0);
    assert_eq!(second["Notes"][0]["GraceFret"], "10");
    assert_eq!(second["ColumnMetas"][0]["Strum"], "Down");
    assert_eq!(second["ChordMarks"][0]["Text"], "C");
    assert_eq!(bars[2].notes[0].column, 0);
    let undone = store.move_history(&song.id, insert.revision, HistoryAction::Undo).unwrap();
    assert_eq!(undone.score, song.pack.score);
    let deleted = store.edit(&song.id, undone.revision, |score| {
        score.edit_tab(TabEdit::ShiftSlot { section: 0, bar: 0, column: 2, insert: false })
    }).unwrap();
    let bars = &deleted.score.tab_sections[0].bars;
    assert_eq!(bars.len(), 2);
    assert_eq!(bars[0].notes[0].column, 2);
    assert_eq!(bars[1].notes[0].column, 0);
}

#[test]
fn pastes_tab_bar_using_source_grid_and_preserves_history() {
    let temp = tempfile::tempdir().unwrap();
    let mut store = Library::open(temp.path()).unwrap();
    let mut input = pack();
    input.score = decode_json(br#"{"TabSections":[{"Bars":[
      {"ColumnCount":8,"Marker":"A","TimeSignature":"6/8","PickupTicks":480,"RepeatEnd":true,
       "Notes":[{"Column":0,"Fret":"3"},{"Column":1,"Fret":"5"},{"Column":2,"Fret":"7","GraceFret":"5"},{"Column":3,"Fret":"9"}],
       "ColumnMetas":[{"Column":2,"Strum":"Down","TupletGroup":3}],"ChordMarks":[{"Column":2,"Text":"Dm"}]},
      {"ColumnCount":4,"RepeatStart":true,"Notes":[{"Column":3,"Fret":"12"}]}]}]}"#).unwrap();
    let song = store.import(input).unwrap();
    let source = song.pack.score.tab_sections[0].bars[0].clone();
    let pasted = store.edit(&song.id, song.revision, |score| {
        score.edit_tab(TabEdit::PasteBar { section: 0, bar: 1, source })
    }).unwrap();
    let bars = &pasted.score.tab_sections[0].bars;
    assert_eq!(bars[0], song.pack.score.tab_sections[0].bars[0]);
    let target = serde_json::to_value(&bars[1]).unwrap();
    assert_eq!(target["ColumnCount"], 8);
    assert_eq!(target["Marker"], "A");
    assert_eq!(target["TimeSignature"], "6/8");
    assert_eq!(target["PickupTicks"], 480);
    assert_eq!(target["RepeatEnd"], true);
    assert!(target.get("RepeatStart").is_none());
    assert_eq!(target["Notes"].as_array().unwrap().len(), 4);
    assert_eq!(target["Notes"][0]["Column"], 0);
    assert_eq!(target["Notes"][0]["Fret"], "3");
    assert_eq!(target["Notes"][1]["Column"], 1);
    assert_eq!(target["Notes"][1]["Fret"], "5");
    assert_eq!(target["Notes"][2]["Column"], 2);
    assert_eq!(target["Notes"][2]["GraceFret"], "5");
    assert_eq!(target["Notes"][3]["Column"], 3);
    assert_eq!(target["ColumnMetas"][0]["TupletGroup"], 3);
    assert_eq!(target["ChordMarks"][0]["Column"], 2);
    assert_eq!(target["ChordMarks"][0]["Text"], "Dm");
    drop(store);
    let mut store = Library::open(temp.path()).unwrap();
    let undone = store.move_history(&song.id, pasted.revision, HistoryAction::Undo).unwrap();
    assert_eq!(undone.score.tab_sections[0].bars[1].column_count, 4);
    assert_eq!(undone.score, song.pack.score);
    let redone = store.move_history(&song.id, undone.revision, HistoryAction::Redo).unwrap();
    assert_eq!(redone.score, pasted.score);
}

#[test]
fn applies_legacy_tab_patterns_with_chord_marks_and_undo() {
    let temp = tempfile::tempdir().unwrap();
    let mut store = Library::open(temp.path()).unwrap();
    let mut input = pack();
    input.score = decode_json(r#"{"TabSections":[{"ColumnsPerBar":8,"Bars":[{"Marker":"保留标记","RepeatEnd":true,
        "ChordMarks":null,"Notes":[{"Column":1,"StringIndex":0,"Fret":"12"}],
        "ColumnMetas":[{"Column":1,"Duration":4}]}]}]}"#.as_bytes()).unwrap();
    let song = store.import(input).unwrap();
    let marked = store.edit(&song.id, song.revision, |score| {
        score.edit_tab(serde_json::from_value(serde_json::json!({
            "kind":"setChordMark","section":0,"bar":0,"column":0,"text":" C "
        })).unwrap())
    }).unwrap();
    let apply = |pattern| serde_json::from_value::<TabEdit>(serde_json::json!({
        "kind":"applyBarPattern","section":0,"bar":0,"pattern":pattern
    })).unwrap();
    let strum = store.edit(&song.id, marked.revision, |score| score.edit_tab(apply("strum44"))).unwrap();
    let json: serde_json::Value = serde_json::from_str(&store.export_score(&song.id, strum.revision).unwrap()).unwrap();
    let bar = &json["TabSections"][0]["Bars"][0];
    assert_eq!(bar["Marker"], "保留标记");
    assert_eq!(bar["RepeatEnd"], true);
    assert_eq!(bar["ChordMarks"][0]["Text"], "C");
    assert_eq!(bar["Notes"].as_array().unwrap().len(), 0);
    assert_eq!(bar["ColumnMetas"].as_array().unwrap().iter().map(|meta| {
        (meta["Column"].as_i64().unwrap(), meta["Strum"].as_i64().unwrap())
    }).collect::<Vec<_>>(), [(0, 1), (2, 1), (3, 2), (5, 2), (6, 1), (7, 2)]);
    let steps = strum.score.tab_preview(0).unwrap();
    assert_eq!(steps[0].strum_interval_ms, 11);
    assert!(!steps[0].notes.is_empty());
    let undone = store.move_history(&song.id, strum.revision, HistoryAction::Undo).unwrap();
    assert_eq!(undone.score, marked.score);
    let fingered = store.edit(&song.id, undone.revision, |score| score.edit_tab(apply("arpeggio34"))).unwrap();
    assert_eq!(fingered.score.tab_sections[0].bars[0].notes.iter().map(|note| (note.string_index, note.fret.as_str())).collect::<Vec<_>>(),
        [(4,"0"), (2,"0"), (1,"0"), (0,"0"), (1,"0"), (2,"0")]);
    let next = store.edit(&song.id, fingered.revision, |score| score.edit_tab(apply("arpeggio44"))).unwrap();
    assert_eq!(next.score.tab_sections[0].bars[0].notes.len(), 8);
}

#[test]
fn edits_column_expression_for_playback_and_preserves_legacy_attributes() {
    let temp = tempfile::tempdir().unwrap();
    let mut store = Library::open(temp.path()).unwrap();
    let mut input = pack();
    input.score = decode_json(br#"{"TabSections":[{"ColumnsPerBar":8,"Bars":[{"ColumnCount":8,
      "Notes":[{"Column":0,"StringIndex":0,"Fret":"3"},{"Column":0,"StringIndex":5,"Fret":"5"}],
      "ColumnMetas":[{"Column":0,"Duration":"Quarter","LegacyNote":"keep"}]}]}]}"#).unwrap();
    let song = store.import(input).unwrap();
    let column_edit = |tuplet| serde_json::from_value::<TabEdit>(serde_json::json!({
        "kind":"setRhythm","section":0,"bar":0,"column":0,"duration":8,"dotted":false,"rest":false,
        "expression":{"tuplet":tuplet,"strum":1,"accent":true,"palmMute":true,"letRing":true}
    })).unwrap();
    assert!(store.edit(&song.id, song.revision, |score| score.edit_tab(column_edit(8))).is_err());
    let edited = store.edit(&song.id, song.revision, |score| score.edit_tab(column_edit(3))).unwrap();
    let steps = edited.score.tab_preview(0).unwrap();
    let beat = &steps[0];
    assert!((beat.quarter_beats - 1.0 / 3.0).abs() < 1e-8);
    assert_eq!(beat.notes[0].string, 5);
    assert_eq!(beat.strum_interval_ms, 11);
    assert!(beat.accent && beat.palm_mute && beat.let_ring);
    let json: serde_json::Value = serde_json::from_str(&store.export_score(&song.id, edited.revision).unwrap()).unwrap();
    assert_eq!(json["TabSections"][0]["Bars"][0]["ColumnMetas"][0]["LegacyNote"], "keep");
    let undone = store.move_history(&song.id, edited.revision, HistoryAction::Undo).unwrap();
    assert_eq!(undone.score, song.pack.score);
}

#[test]
fn toggles_tab_marks_without_rewriting_other_fields_and_undoes_rest() {
    let temp = tempfile::tempdir().unwrap();
    let mut store = Library::open(temp.path()).unwrap();
    let mut input = pack();
    input.score = decode_json(br#"{"TabSections":[{"Bars":[{"ColumnCount":8,
      "Notes":[{"Column":0,"StringIndex":0,"Fret":"3"},{"Column":0,"StringIndex":5,"Fret":"5"},{"Column":4,"Fret":"7"}],
      "ColumnMetas":[{"Column":0,"Duration":"Quarter","Strum":"Down","LegacyNote":"keep"}]}]}]}"#).unwrap();
    let song = store.import(input).unwrap();
    let toggle = |mark| serde_json::from_value::<TabEdit>(serde_json::json!({
        "kind":"toggleColumnMark","section":0,"bar":0,"column":0,"mark":mark,
    })).unwrap();
    let mut revision = song.revision;
    for mark in ["dotted", "accent", "palmMute", "letRing", "palmMute"] {
        revision = store.edit(&song.id, revision, |score| score.edit_tab(toggle(mark))).unwrap().revision;
    }
    let rested = store.edit(&song.id, revision, |score| score.edit_tab(toggle("rest"))).unwrap();
    let steps = rested.score.tab_preview(0).unwrap();
    assert!(steps[0].is_rest && steps[0].notes.is_empty());
    assert_eq!(rested.score.tab_sections[0].bars[0].notes.len(), 1);
    let undone = store.move_history(&song.id, rested.revision, HistoryAction::Undo).unwrap();
    let step = &undone.score.tab_preview(0).unwrap()[0];
    assert_eq!(step.notes.len(), 2);
    assert_eq!(step.quarter_beats, 1.5);
    assert!(step.accent && step.let_ring && !step.palm_mute);
    let bar = serde_json::to_value(&undone.score.tab_sections[0].bars[0]).unwrap();
    assert_eq!(bar["ColumnMetas"][0]["Duration"], "Quarter");
    assert_eq!(bar["ColumnMetas"][0]["Strum"], "Down");
    assert_eq!(bar["ColumnMetas"][0]["LegacyNote"], "keep");
}

#[test]
fn cycles_legacy_tab_techniques_and_restores_custom_curve_on_undo() {
    let temp = tempfile::tempdir().unwrap();
    let mut store = Library::open(temp.path()).unwrap();
    let mut input = pack();
    input.score = decode_json(br#"{"TabSections":[{"Bars":[{"Notes":[
      {"Column":0,"StringIndex":0,"Fret":"12","Technique":"BendFull","GraceFret":"10",
       "GraceLink":"Slide","BendCurve":[{"Position":0,"Semitones":1}]},
      {"Column":0,"StringIndex":1,"Fret":"7","Technique":"Tap"}]}]}]}"#).unwrap();
    let song = store.import(input).unwrap();
    let cycle = |shortcut, column| serde_json::from_value::<TabEdit>(serde_json::json!({
        "kind":"cycleNoteTechnique","section":0,"bar":0,"column":column,"stringIndex":0,"shortcut":shortcut,
    })).unwrap();
    let no_change = store.edit(&song.id, song.revision, |score| score.edit_tab(cycle("bend", 1))).unwrap();
    assert_eq!(no_change.revision, song.revision);
    let changed = store.edit(&song.id, song.revision, |score| score.edit_tab(cycle("bend", 0))).unwrap();
    let steps = changed.score.tab_preview(0).unwrap();
    let effect = steps[0].notes[0].pitch_effect.as_ref().unwrap();
    assert!(effect.vibrato.is_some());
    assert_eq!(effect.curve[0], (0.0, 0.0));
    let json = serde_json::to_value(&changed.score.tab_sections[0].bars[0]).unwrap();
    assert_eq!(json["Notes"][0]["Technique"], 12);
    assert_eq!(json["Notes"][0]["GraceFret"], "10");
    assert!(json["Notes"][0].get("BendCurve").is_none());
    assert_eq!(json["Notes"][1]["Technique"], "Tap");
    let undo = store.move_history(&song.id, changed.revision, HistoryAction::Undo).unwrap();
    assert_eq!(undo.score, song.pack.score);
    let mut revision = undo.revision;
    for (shortcut, expected) in [
        ("bend", 12), ("bend", 2), ("bend", 3), ("bend", 10), ("bend", 13), ("bend", 14), ("bend", 0),
        ("vibrato", 6), ("vibrato", 15), ("vibrato", 0), ("harmonic", 4), ("harmonic", 5),
        ("harmonic", 16), ("harmonic", 0), ("tap", 11), ("tap", 0), ("ghostNote", 7), ("slideOut", 9),
    ] {
        let changed = store.edit(&song.id, revision, |score| score.edit_tab(cycle(shortcut, 0))).unwrap();
        let bar = serde_json::to_value(&changed.score.tab_sections[0].bars[0]).unwrap();
        assert_eq!(bar["Notes"][0]["Technique"], expected);
        revision = changed.revision;
    }
}

#[test]
fn connected_fret_entry_updates_playback_and_undoes_in_one_edit() {
    let temp = tempfile::tempdir().unwrap();
    let mut store = Library::open(temp.path()).unwrap();
    let mut input = pack();
    input.score = decode_json(br#"{"TabSections":[{"Bars":[{"Notes":[{"Column":0,"Fret":"5","LinkToNext":"Tie"}]}]}]}"#).unwrap();
    let song = store.import(input).unwrap();
    let connected = |fret, column, grace| serde_json::from_value::<TabEdit>(serde_json::json!({
        "kind":"setConnectedFret","section":0,"bar":0,"column":column,"stringIndex":0,"fret":fret,"grace":grace,
    })).unwrap();
    let mut revision = song.revision;
    for (link, expected) in [(1, "HammerOn"), (2, "PullOff"), (3, "Slide")] {
        let edited = store.edit(&song.id, revision, |score| {
            score.edit_tab(connected(7, 0, serde_json::json!({"fret":"5","link":link})))
        }).unwrap();
        let steps = serde_json::to_value(edited.score.tab_preview(0).unwrap()).unwrap();
        assert_eq!(steps[0]["notes"][0]["pitch"], 71);
        assert_eq!(steps[0]["notes"][0]["grace"], serde_json::json!([69, expected]));
        assert_eq!(steps[0]["notes"][0]["linkToNext"], "Tie");
        let undone = store.move_history(&song.id, edited.revision, HistoryAction::Undo).unwrap();
        assert_eq!(undone.score, song.pack.score);
        revision = undone.revision;
    }
    let slide = store.edit(&song.id, revision, |score| {
        score.edit_tab(connected(12, 1, serde_json::Value::Null))
    }).unwrap();
    let steps = slide.score.tab_preview(0).unwrap();
    let note = &steps.iter().find(|step| step.columns.0 == 1.0).unwrap().notes[0];
    assert_eq!(note.pitch, 76);
    assert!(note.grace.is_none());
    assert_eq!(note.pitch_effect.as_ref().unwrap().curve[0], (0.0, -2.0));
}

#[test]
fn edits_tab_grace_notes_and_preserves_playback_metadata_through_export_and_undo() {
    let temp = tempfile::tempdir().unwrap();
    let mut store = Library::open(temp.path()).unwrap();
    let mut input = pack();
    input.score = decode_json(br#"{"Capo":"2","TabSections":[{"ColumnsPerBar":4,"Bars":[{"ColumnCount":4,
        "Notes":[{"Column":0,"StringIndex":0,"Fret":"12","BendCurve":[{"Position":0,"Semitones":0}]}]}]}]}"#).unwrap();
    let song = store.import(input).unwrap();
    let grace_edit = |fret: &str, link| {
        serde_json::from_value::<TabEdit>(serde_json::json!({
            "kind":"setArticulation","section":0,"bar":0,"column":0,"stringIndex":0,
            "grace":{"fret":fret,"link":link}
        })).unwrap()
    };
    assert!(store.edit(&song.id, song.revision, |score| score.edit_tab(grace_edit("37", 1))).is_err());
    let marked = store.edit(&song.id, song.revision, |score| score.edit_tab(grace_edit("10", 1))).unwrap();
    let steps = marked.score.tab_preview(0).unwrap();
    let note = &steps[0].notes[0];
    assert_eq!(note.pitch, 78);
    assert_eq!(note.grace, Some((76, stringnote_score::TabPlaybackLink::HammerOn)));
    let export: serde_json::Value = serde_json::from_str(&store.export_score(&song.id, marked.revision).unwrap()).unwrap();
    let serialized = &export["TabSections"][0]["Bars"][0]["Notes"][0];
    assert_eq!(serialized["GraceFret"], "10");
    assert_eq!(serialized["GraceLink"], 1);
    assert!(serialized["BendCurve"].is_array());
    let cleared = store.edit(&song.id, marked.revision, |score| score.edit_tab(grace_edit("", 1))).unwrap();
    assert!(cleared.score.tab_preview(0).unwrap()[0].notes[0].grace.is_none());
    let undone = store.move_history(&song.id, cleared.revision, HistoryAction::Undo).unwrap();
    assert_eq!(undone.score, marked.score);
}

#[test]
fn saves_multiple_stacked_lyric_drafts_in_one_undoable_edit() {
    let temp = tempfile::tempdir().unwrap();
    let mut store = Library::open(temp.path()).unwrap();
    let mut input = pack();
    input.score = decode_json(
        r#"{"Lines":[{"Text":"甲乙丙","Chords":[{"Name":"C","Position":1}]},
         {"Text":"再唱","AltLyrics":["又唱"]},{"Text":"→ 反复 [副歌]","IsReferenceLine":true}]}"#.as_bytes(),
    ).unwrap();
    let song = store.import(input).unwrap();
    let original = &song.pack.score;
    let mut direct: Score = serde_json::from_value(serde_json::to_value(original).unwrap()).unwrap();
    let invalid = serde_json::from_value(serde_json::json!({"kind":"updateStackedRows","rows":[
        {"index":0,"text":"今甲乙丙","alternate":["又一遍"]},
        {"index":2,"text":"不应修改","alternate":[]}
    ]})).unwrap();
    assert!(direct.edit_lyric_structure(invalid).is_err());
    assert_eq!(&direct, original);
    let edit = serde_json::from_value(serde_json::json!({"kind":"updateStackedRows","rows":[
        {"index":0,"text":"今甲乙丙","alternate":["第二遍","","第四遍"," "]},
        {"index":1,"text":"再唱","alternate":[]}
    ]})).unwrap();
    let saved = store.edit(&song.id, song.revision, |score| score.edit_lyric_structure(edit)).unwrap();
    assert_eq!(saved.score.lines[0].alt_lyrics, ["第二遍", "", "第四遍"]);
    assert_eq!(saved.score.lines[0].chords[0].position, 2);
    assert!(saved.score.lines[1].alt_lyrics.is_empty());
    assert_eq!(saved.score.lines[2], original.lines[2]);
    let undone = store.move_history(&song.id, saved.revision, HistoryAction::Undo).unwrap();
    assert_eq!(&undone.score, original);
}

#[test]
fn stacks_four_selected_parts_in_score_order_as_one_edit() {
    let temp = tempfile::tempdir().unwrap();
    let mut store = Library::open(temp.path()).unwrap();
    let mut input = pack();
    input.score = decode_json(
        r#"{"Lines":[
          {"Text":"甲","PartTitle":"主段","Chords":[{"Name":"C","Position":0,"ShapeId":"C-test"}]},
          {"Text":"乙"},
          {"Text":"丙","PartTitle":"短段"},
          {"Text":"隔句","PartTitle":"间隔"},
          {"Text":"丁","PartTitle":"长段","AltLyrics":["又丁"]},
          {"Text":"戊"},
          {"Text":"多一句","Chords":[{"Name":"G","Position":0}]},
          {"Text":"己","PartTitle":"末段"},
          {"Text":"庚"},
          {"Text":"→ 反复 [主段]","IsReferenceLine":true}],
          "TabSections":[{"Kind":"Interlude","InsertAfterLineIndex":3}]}"#.as_bytes(),
    ).unwrap();
    let song = store.import(input).unwrap();
    let stack = |starts| LyricStructureEdit::StackSelectedParts { starts };
    assert!(store.edit(&song.id, song.revision, |score| {
        score.edit_lyric_structure(stack(vec![0, 3]))
    }).is_err());
    assert_eq!(store.load(&song.id).unwrap().pack.score, song.pack.score);
    let edited = store.edit(&song.id, song.revision, |score| {
        score.edit_lyric_structure(stack(vec![7, 4, 0, 2]))
    }).unwrap();
    let lines = &edited.score.lines;
    assert_eq!(lines.iter().map(|line| line.text.as_str()).collect::<Vec<_>>(),
        ["甲", "乙", "多一句", "隔句", "→ 反复 [主段]"]);
    assert_eq!(lines[0].alt_lyrics, ["丙", "丁", "又丁", "己"]);
    assert_eq!(lines[1].alt_lyrics, ["", "戊", "", "庚"]);
    assert_eq!(lines[0].chords[0].shape_id, "C-test");
    assert_eq!(lines[2].chords[0].name, "G");
    assert_eq!(serde_json::to_value(&edited.score).unwrap()["TabSections"][0]["InsertAfterLineIndex"], 3);
    let undone = store.move_history(&song.id, edited.revision, HistoryAction::Undo).unwrap();
    assert_eq!(undone.score, song.pack.score);
}

#[test]
fn copies_chords_from_first_marked_part_with_chords_and_undoes_all_targets() {
    let temp = tempfile::tempdir().unwrap();
    let mut store = Library::open(temp.path()).unwrap();
    let mut input = pack();
    input.score = decode_json(
        r#"{"Lines":[
          {"Text":"短句","PartTitle":"开头"},
          {"Text":"甲乙丙丁","PartTitle":"主歌","Chords":[{"Name":"C","Position":2,"BeforeChar":true,"ShapeId":"C-test"}]},
          {"Text":"留白"},
          {"Text":"春🌙夏秋冬夜","PartTitle":"副歌","Chords":[{"Name":"G","Position":0}]},
          {"Text":"回来","Chords":[{"Name":"Am","Position":0}]},
          {"Text":"额外一句","AltLyrics":["另一句"],"Chords":[{"Name":"F","Position":0}]},
          {"Text":"→ 反复 [主歌]","IsReferenceLine":true},
          {"Text":"尾声"}],
          "TabSections":[{"Kind":"Interlude","InsertAfterLineIndex":4}]}"#.as_bytes(),
    ).unwrap();
    let song = store.import(input).unwrap();
    assert!(store.edit(&song.id, song.revision, |score| {
        score.edit_lyric_structure(LyricStructureEdit::CopyPartChords { starts: vec![1, 3, 6] })
    }).is_err());
    assert_eq!(store.load(&song.id).unwrap().pack.score, song.pack.score);
    let copied = store.edit(&song.id, song.revision, |score| {
        score.edit_lyric_structure(LyricStructureEdit::CopyPartChords { starts: vec![3, 0, 1, 3] })
    }).unwrap();
    let lines = &copied.score.lines;
    assert_eq!(lines[0].chords[0].position, 1);
    assert_eq!(lines[3].chords[0].position, 4);
    assert_eq!(lines[3].chords[0].shape_id, "C-test");
    assert!(lines[3].chords[0].before_char);
    assert!(lines[4].chords.is_empty());
    assert_eq!(lines[1..3], song.pack.score.lines[1..3]);
    assert_eq!(lines[5..], song.pack.score.lines[5..]);
    assert_eq!(copied.score.tab_sections, song.pack.score.tab_sections);
    let undone = store.move_history(&song.id, copied.revision, HistoryAction::Undo).unwrap();
    assert_eq!(undone.score, song.pack.score);
}

#[test]
fn edits_part_names_copies_and_references_without_losing_score_structure() {
    let temp = tempfile::tempdir().unwrap();
    let mut store = Library::open(temp.path()).unwrap();
    let mut input = pack();
    input.score = decode_json(
        r#"{"Lines":[
          {"Text":"一起唱","PartTitle":"主歌","RepeatCount":2,"Chords":[{"Name":"C","Position":1}]},
          {"Text":"听风","AltLyrics":["看雨"]},
          {"Text":"→ 反复 [主歌]","IsReferenceLine":true},
          {"Text":"收尾"}],
          "TabSections":[{"Kind":"Interlude","InsertAfterLineIndex":3}]}"#.as_bytes(),
    ).unwrap();
    let song = store.import(input).unwrap();
    let renamed = store.edit(&song.id, song.revision, |score| {
        score.edit_lyric_structure(LyricStructureEdit::SetPartTitle { index: 0, title: "副歌".into() })
    }).unwrap();
    assert_eq!(renamed.score.lines[2].text, "→ 反复 [副歌]");
    let copied = store.edit(&song.id, renamed.revision, |score| {
        score.edit_lyric_structure(LyricStructureEdit::InsertPart {
            index: 2,
            source: stringnote_score::PartSource::Copy { start: 0, title: "副歌".into(), include_chords: true },
        })
    }).unwrap();
    assert_eq!(copied.score.lines[0..2], copied.score.lines[2..4]);
    let removed = store.edit(&song.id, copied.revision, |score| {
        score.edit_lyric_structure(LyricStructureEdit::Remove { index: 4 })
    }).unwrap();
    let json = serde_json::to_value(&removed.score).unwrap();
    assert_eq!(removed.score.lines[4].text, "收尾");
    assert_eq!(json["Lines"][4]["PartTitle"], "段落 4");
    assert_eq!(json["TabSections"][0]["InsertAfterLineIndex"], 4);
    let undone = store.move_history(&song.id, removed.revision, HistoryAction::Undo).unwrap();
    assert_eq!(undone.score, copied.score);
}

#[test]
fn expands_stacked_parts_in_verse_order_and_undoes_the_whole_edit() {
    let temp = tempfile::tempdir().unwrap();
    let mut store = Library::open(temp.path()).unwrap();
    let mut input = pack();
    input.score = decode_json(
        r#"{"Lines":[
          {"Text":"甲乙丙丁","PartTitle":"主歌","AltLyrics":["春 🌙 夏 秋 冬 夜","末句"],"Chords":[{"Name":"C","Position":2,"BeforeChar":true,"ShapeId":"C-test"}]},
          {"Text":"原来","AltLyrics":["回  来"," "]},
          {"Text":"→ 反复 [主歌]","IsReferenceLine":true},
          {"Text":"尾声","PartTitle":"尾声","AltLyrics":["再唱"]}],
          "TabSections":[{"Kind":"Interlude","InsertAfterLineIndex":3}]}"#.as_bytes(),
    ).unwrap();
    let song = store.import(input).unwrap();
    let single = store.edit(&song.id, song.revision, |score| {
        score.edit_lyric_structure(LyricStructureEdit::ExpandStacked { start: Some(0) })
    }).unwrap();
    assert_eq!(single.score.lines.last().unwrap().alt_lyrics, vec!["再唱"]);
    let undone = store.move_history(&song.id, single.revision, HistoryAction::Undo).unwrap();
    let all = store.edit(&song.id, undone.revision, |score| {
        score.edit_lyric_structure(LyricStructureEdit::ExpandStacked { start: None })
    }).unwrap();
    let json = serde_json::to_value(&all.score).unwrap();
    assert_eq!(all.score.lines.iter().map(|line| line.text.as_str()).collect::<Vec<_>>(),
        ["甲乙丙丁", "原来", "春 🌙 夏 秋 冬 夜", "回 来", "末句", "→ 反复 [主歌]", "尾声", "再唱"]);
    assert_eq!(json["Lines"][2]["PartTitle"], "主歌 · 第2遍");
    assert_eq!(json["Lines"][4]["PartTitle"], "主歌 · 第3遍");
    assert_eq!(json["Lines"][7]["PartTitle"], "尾声 · 第2遍");
    assert_eq!(json["Lines"][5]["IsReferenceLine"], true);
    assert_eq!(json["TabSections"][0]["InsertAfterLineIndex"], 6);
    let chord = &all.score.lines[2].chords[0];
    assert_eq!(chord.position, 7);
    assert!(chord.before_char);
    assert_eq!(chord.shape_id, "C-test");
    assert!(all.score.lines.iter().all(|line| line.alt_lyrics.is_empty()));
    let restored = store.move_history(&song.id, all.revision, HistoryAction::Undo).unwrap();
    assert_eq!(restored.score, song.pack.score);
}

#[test]
fn pastes_line_chords_proportionally_with_fingerings_and_undo() {
    let temp = tempfile::tempdir().unwrap();
    let mut store = Library::open(temp.path()).unwrap();
    let mut input = pack();
    input.score = decode_json(
        r#"{"Lines":[{"Text":"甲😀乙丙","Chords":[{"Name":"C","Position":1,"BeforeChar":true,"ShapeId":"C-test"},{"Name":"Am","Position":5}]},
        {"Text":"春🌙夏秋冬夜","Chords":[{"Name":"G","Position":0}]}]}"#.as_bytes(),
    ).unwrap();
    let song = store.import(input).unwrap();
    let source = &song.pack.score.lines[0];
    let edited = store.edit(&song.id, song.revision, |score| {
        score.edit_chord(1, ChordEdit::PasteLine {
            source_text: source.text.clone(),
            chords: source.chords.clone(),
            whole_part: false,
        })
    }).unwrap();
    let pasted = &edited.score.lines[1].chords;
    assert_eq!(pasted.len(), 2);
    assert_eq!(pasted[0].name, "C");
    assert_eq!(pasted[0].position, 3);
    assert!(pasted[0].before_char);
    assert_eq!(pasted[0].shape_id, "C-test");
    assert_eq!(pasted[1].position, 7);
    let undone = store.move_history(&song.id, edited.revision, HistoryAction::Undo).unwrap();
    assert_eq!(undone.score, song.pack.score);
}

#[test]
fn pastes_chords_into_the_enclosing_part_as_one_history_step() {
    let temp = tempfile::tempdir().unwrap();
    let mut store = Library::open(temp.path()).unwrap();
    let mut input = pack();
    input.score = decode_json(
        r#"{"Lines":[
          {"Text":"甲乙丙丁","PartTitle":"主歌","Chords":[{"Name":"C","Position":2,"BeforeChar":true,"ShapeId":"C-test"}]},
          {"Text":"春🌙夏秋冬夜","PartTitle":"副歌","Chords":[{"Name":"G","Position":0}]},
          {"Text":"短句"},
          {"Text":"→ 反复 [主歌]","IsReferenceLine":true},
          {"Text":"尾句","Chords":[{"Name":"Am","Position":0}]}],
          "TabSections":[{"Kind":"Interlude","InsertAfterLineIndex":2}]}"#.as_bytes(),
    ).unwrap();
    let song = store.import(input).unwrap();
    let original = &song.pack.score;
    let paste = || ChordEdit::PasteLine {
        source_text: original.lines[0].text.clone(),
        chords: original.lines[0].chords.clone(),
        whole_part: true,
    };
    assert!(store.edit(&song.id, song.revision, |score| score.edit_chord(3, paste())).is_err());
    let edited = store.edit(&song.id, song.revision, |score| score.edit_chord(2, paste())).unwrap();
    assert_eq!(edited.score.lines[0], original.lines[0]);
    assert_eq!(edited.score.lines[3..], original.lines[3..]);
    assert_eq!(edited.score.tab_sections, original.tab_sections);
    for (index, position) in [(1, 4), (2, 1)] {
        assert_eq!(edited.score.lines[index].text, original.lines[index].text);
        assert_eq!(edited.score.lines[index].chords.len(), 1);
        let chord = &edited.score.lines[index].chords[0];
        assert_eq!(chord.position, position);
        assert_eq!(chord.name, "C");
        assert_eq!(chord.shape_id, "C-test");
        assert!(chord.before_char);
    }
    let undone = store.move_history(&song.id, edited.revision, HistoryAction::Undo).unwrap();
    assert_eq!(undone.score, *original);
    let redone = store.move_history(&song.id, undone.revision, HistoryAction::Redo).unwrap();
    assert_eq!(redone.score, edited.score);
}

#[test]
fn moves_chord_between_lines_without_overwriting_an_occupied_slot() {
    let temp = tempfile::tempdir().unwrap();
    let mut store = Library::open(temp.path()).unwrap();
    let mut input = pack();
    input.score = decode_json(
        r#"{"Lines":[{"Text":"前一句","Chords":[{"Name":"Am","Position":1,"ShapeId":"Am-test"}]},
        {"Text":"后一句","Chords":[{"Name":"C","Position":0}]}]}"#.as_bytes(),
    ).unwrap();
    let song = store.import(input).unwrap();
    assert!(store.edit(&song.id, song.revision, |score| score.relocate_chord(0, 0, 1, 0, false)).is_err());
    assert_eq!(store.load(&song.id).unwrap().pack.score, song.pack.score);
    let moved = store.edit(&song.id, song.revision, |score| score.relocate_chord(0, 0, 1, 2, false)).unwrap();
    assert!(moved.score.lines[0].chords.is_empty());
    assert_eq!(moved.score.lines[1].chords[1].name, "Am");
    assert_eq!(moved.score.lines[1].chords[1].shape_id, "Am-test");
    assert_eq!(moved.score.lines[1].chords[1].position, 2);
    let undone = store.move_history(&song.id, moved.revision, HistoryAction::Undo).unwrap();
    assert_eq!(undone.score, song.pack.score);
}

#[test]
fn compose_lyrics_chords_undo_reopen_and_export() {
    let temp = tempfile::tempdir().unwrap();
    let mut store = Library::open(temp.path()).unwrap();
    let score = Score::import_lyrics(
        "[ti:后台制谱]\n[ar:弦笺]\n[00:02.30]今夜😀有风\n".as_bytes(),
        "demo",
    )
    .unwrap();
    let song = store
        .import(PracticePack {
            score,
            backing: None,
            audio: None,
        })
        .unwrap();
    let inserted = store
        .edit(&song.id, song.revision, |score| {
            score.edit_chord(
                0,
                ChordEdit::Set {
                    name: "Am".into(),
                    position: 4,
                    before_char: false,
                },
            )
        })
        .unwrap();
    let chord = &inserted.score.lines[0].chords[0];
    assert_eq!(
        stringnote_score::saved_chord_fingering(&chord.name, &chord.shape_id),
        Some([None, Some(0), Some(2), Some(2), Some(1), Some(0)])
    );
    let moved = store
        .edit(&song.id, inserted.revision, |score| {
            assert!(score.lines[0].move_chord(0, 5, false));
            Ok(())
        })
        .unwrap();
    let edited = store
        .edit(&song.id, moved.revision, |score| {
            score.lines[0].edit_text("今天夜😀有风");
            Ok(())
        })
        .unwrap();
    assert_eq!(edited.score.lines[0].chords[0].position, 6);
    let arranged = store
        .edit(&song.id, edited.revision, |score| {
            score.edit_lyric_structure(LyricStructureEdit::InsertPart {
                index: 1,
                source: PartSource::New {
                    title: "副歌".into(),
                    lyrics: "一起唱到天亮".into(),
                },
            })
        })
        .unwrap();
    let undone = store
        .move_history(&song.id, arranged.revision, HistoryAction::Undo)
        .unwrap();
    assert_eq!(undone.score.lines, edited.score.lines);
    let redone = store
        .move_history(&song.id, undone.revision, HistoryAction::Redo)
        .unwrap();
    assert_eq!(redone.score.lines, arranged.score.lines);
    drop(store);
    let store = Library::open(temp.path()).unwrap();
    let reopened = store.load(&song.id).unwrap();
    assert_eq!(reopened.revision, redone.revision);
    assert!(reopened.history.can_undo);
    assert_eq!(reopened.pack.score.lines[0].text, "今天夜😀有风");
    assert_eq!(reopened.pack.score.lines[0].chords[0].position, 6);
    assert_eq!(reopened.pack.score.lines[1].text, "一起唱到天亮");
    let exported: Score = decode_json(
        store
            .export_score(&song.id, reopened.revision)
            .unwrap()
            .as_bytes(),
    )
    .unwrap();
    assert_eq!(exported.title, "后台制谱");
    assert_eq!(serde_json::to_value(&exported).unwrap()["Lines"][1]["PartTitle"], "副歌");
    assert_eq!(exported.lines, reopened.pack.score.lines);
}

#[test]
fn filters_legacy_and_edited_favorites_before_search_results_are_returned() {
    let temp = tempfile::tempdir().unwrap();
    let mut store = Library::open(temp.path()).unwrap();
    let legacy = store
        .import(PracticePack {
            score: decode_json(r#"{"Title":"旧收藏歌曲","Favorite":true}"#.as_bytes()).unwrap(),
            backing: None,
            audio: None,
        })
        .unwrap();
    let other = store.import(pack()).unwrap();
    assert_eq!(
        store.search_filtered("", true, Some("未分类")).unwrap()[0].id,
        legacy.id
    );
    assert!(
        store
            .search_filtered("山海之", true, None)
            .unwrap()
            .is_empty()
    );
    assert!(store.categories().unwrap().contains(&"指弹".to_owned()));
    assert!(store.categories().unwrap().contains(&"未分类".to_owned()));
    let edited = store
        .edit(&other.id, other.revision, |score| {
            score.set_favorite(true);
            Ok(())
        })
        .unwrap();
    let matches = store.search_filtered("山海之", true, Some("指弹")).unwrap();
    assert!(matches[0].favorite);
    assert_eq!(matches[0].id, other.id);
    assert!(
        store
            .search_filtered("山海之", true, Some("未分类"))
            .unwrap()
            .is_empty()
    );
    store
        .move_history(&other.id, edited.revision, HistoryAction::Undo)
        .unwrap();
    assert!(
        store
            .search_filtered("山海之", true, None)
            .unwrap()
            .is_empty()
    );
}

#[test]
fn creates_song_and_updates_library_search_when_details_change() {
    let temp = tempfile::tempdir().unwrap();
    let mut store = Library::open(temp.path()).unwrap();
    let entry = store
        .import(PracticePack {
            score: Score::new_lyric_score(),
            backing: None,
            audio: None,
        })
        .unwrap();
    assert_eq!(entry.pack.score.lines.len(), 1);
    let id = &entry.id;
    let updated = store
        .edit(id, entry.revision, |score| {
            score.edit_details(stringnote_score::ScoreDetails {
                title: " 长亭外 ".into(),
                artist: "李叔同".into(),
                category: "校园民谣".into(),
            })
        })
        .unwrap();
    assert!(store.search("未命名").unwrap().is_empty());
    let matches = store.search("李叔同").unwrap();
    assert_eq!(matches[0].title, "长亭外");
    assert_eq!(matches[0].category, "校园民谣");
    store
        .move_history(id, updated.revision, HistoryAction::Undo)
        .unwrap();
    assert!(store.search("李叔同").unwrap().is_empty());
    assert_eq!(store.load(id).unwrap().pack.score.title, "未命名歌曲");
}

#[test]
fn saves_practice_settings_and_round_trips_them_through_the_pack() {
    let temp = tempfile::tempdir().unwrap();
    let mut store = Library::open(temp.path()).unwrap();
    let entry = store.import(pack()).unwrap();
    let id = &entry.id;
    assert!(
        store
            .save_practice_settings(id, entry.revision, 90, 0.0, Some((4.0, 3.0)), None)
            .is_err()
    );
    let (revision, _) = store
        .save_practice_settings(id, entry.revision, 90, -0.1234, Some((1.0, 3.0)), Some(0.8534))
        .unwrap();
    assert_eq!(revision, entry.revision + 1);
    assert!(
        store
            .save_practice_settings(id, entry.revision, 80, 0.0, None, None)
            .is_err()
    );
    drop(store);
    let mut store = Library::open(temp.path()).unwrap();
    let bytes = store.load(id).unwrap().pack.into_archive().unwrap();
    let reopened = PracticePack::read(std::io::Cursor::new(bytes))
        .unwrap()
        .backing
        .unwrap();
    assert_eq!(reopened.base_bpm, 90);
    assert_eq!(reopened.speed_ratio, Some(0.853));
    assert!(store.save_practice_settings(id, revision, 90, 0.0, None, Some(1.6)).is_err());
    assert_eq!(reopened.sync_offset_sec, -0.123);
    assert_eq!(
        (reopened.loop_a_sec, reopened.loop_b_sec),
        (Some(1.0), Some(3.0))
    );
    let (_, cleared) = store
        .save_practice_settings(id, revision, 90, 0.0, None, None)
        .unwrap();
    assert_eq!((cleared.loop_a_sec, cleared.loop_b_sec), (None, None));
    assert_eq!(cleared.speed_ratio, Some(0.853));
}

#[test]
fn editing_score_header_bpm_syncs_uncalibrated_backing_and_preserves_manual_base_bpm() {
    let temp = tempfile::tempdir().unwrap();
    let mut store = Library::open(temp.path()).unwrap();
    let mut source = pack();
    source.audio = None;
    source.backing = None;
    source.score.edit_header(ScoreHeaderEdit::Bpm { value: 0 }).unwrap();
    let imported = store.import(source).unwrap();
    let attached = store
        .attach_backing(&imported.id, imported.revision, "solo.wav", pack().audio.unwrap())
        .unwrap();
    assert_eq!(attached.pack.backing.as_ref().unwrap().base_bpm, 80);

    // Score had no BPM so attach_backing defaulted base_bpm to 80. Setting score BPM to 75 syncs base_bpm.
    let (state, backing) = store
        .edit_header(&attached.id, attached.revision, ScoreHeaderEdit::Bpm { value: 75 })
        .unwrap();
    assert_eq!(backing.as_ref().unwrap().base_bpm, 75);
    assert_eq!(store.load(&attached.id).unwrap().pack.backing.unwrap().base_bpm, 75);

    // Updating score BPM again while still in sync keeps backing base_bpm aligned.
    let (state, backing) = store
        .edit_header(&attached.id, state.revision, ScoreHeaderEdit::Bpm { value: 92 })
        .unwrap();
    assert_eq!(backing.as_ref().unwrap().base_bpm, 92);

    // If the user explicitly calibrated backing base_bpm away from score BPM, later header BPM edits preserve it.
    let (rev, _) = store
        .save_practice_settings(&attached.id, state.revision, 88, 0.0, None, Some(1.0))
        .unwrap();
    let (state, backing) = store
        .edit_header(&attached.id, rev, ScoreHeaderEdit::Bpm { value: 96 })
        .unwrap();
    assert_eq!(backing.as_ref().unwrap().base_bpm, 88);
    assert_eq!(store.load(&attached.id).unwrap().pack.backing.unwrap().base_bpm, 88);

    // Clearing score BPM (0) never corrupts backing base_bpm.
    let (_, backing) = store
        .edit_header(&attached.id, state.revision, ScoreHeaderEdit::Bpm { value: 0 })
        .unwrap();
    assert_eq!(backing.as_ref().unwrap().base_bpm, 88);
}

#[test]
fn detaching_backing_keeps_score_and_shared_audio() {
    let temp = tempfile::tempdir().unwrap();
    let mut store = Library::open(temp.path()).unwrap();
    let original = store.import(pack()).unwrap();
    let other = store.duplicate_score(&original.id, original.revision).unwrap();
    let (revision, _) = store
        .save_practice_settings(&original.id, original.revision, 120, 0.25, None, Some(0.75))
        .unwrap();

    assert!(store.detach_backing(&original.id, original.revision).is_err());
    let detached = store.detach_backing(&original.id, revision).unwrap();
    assert_eq!(detached.revision, revision + 1);
    assert_eq!(detached.pack.score.title, original.pack.score.title);
    assert!(detached.pack.backing.is_none());
    assert!(detached.audio_path.is_none());
    assert!(store.load(&original.id).unwrap().pack.audio.is_none());
    assert_eq!(store.load(&other.id).unwrap().pack.audio, original.pack.audio);
    assert!(store.detach_backing(&original.id, detached.revision).is_err());
}

#[test]
fn attaches_audio_to_existing_score_and_rejects_stale_replacement() {
    let temp = tempfile::tempdir().unwrap();
    let mut store = Library::open(temp.path()).unwrap();
    let mut original = pack();
    original.audio = None;
    original.backing = None;
    let entry = store.import(original).unwrap();
    assert!(!store.search("").unwrap()[0].has_backing);
    let audio = pack().audio.unwrap();
    let updated = store
        .attach_backing(&entry.id, entry.revision, "伴奏.wav", audio.clone())
        .unwrap();
    assert_eq!(updated.revision, entry.revision + 1);
    assert!(store.search("").unwrap()[0].has_backing);
    assert!(
        store
            .attach_backing(&entry.id, entry.revision, "stale.wav", audio.clone())
            .is_err()
    );
    let restored = store.load(&entry.id).unwrap();
    assert_eq!(restored.pack.score, entry.pack.score);
    assert_eq!(restored.pack.audio.as_deref(), Some(audio.as_slice()));
    assert_eq!(
        restored.pack.backing.as_ref().unwrap().original_file_name,
        "伴奏.wav"
    );
    assert!(restored.pack.into_archive().is_ok());
}

#[test]
fn deck_bridge_keeps_audio_range_key_and_speed_and_does_not_change_arranged_keys() {
    let temp = tempfile::tempdir().unwrap();
    let mut store = Library::open(temp.path()).unwrap();
    let audio = pack().audio.unwrap();
    let settings = || DeckBackingSettings {
        loop_range: Some((1.0, 3.5)),
        speed: Some(0.85),
        tonic: Some(9),
        minor: true,
    };
    let entry = store.bind_deck_track(None, "测试曲.wav", audio.clone(), settings()).unwrap();
    assert_eq!(entry.pack.score.title, "测试曲");
    assert_eq!(entry.pack.score.category(), "扒谱");
    assert_eq!(entry.pack.score.original_key, "Am");
    let restored = store.load(&entry.id).unwrap();
    let metadata = restored.pack.backing.as_ref().unwrap();
    assert_eq!(metadata.original_file_name, "测试曲.wav");
    assert_eq!((metadata.loop_a_sec, metadata.loop_b_sec), (Some(1.0), Some(3.5)));
    assert_eq!(metadata.speed_ratio, Some(0.85));
    assert_eq!(metadata.user_key, "Am");
    assert_eq!(restored.pack.audio.as_deref(), Some(audio.as_slice()));
    let mut source = pack();
    source.score.original_key = "C".into();
    source.score.selected_key = "C".into();
    let arranged = store.import(source).unwrap();
    let updated = store.bind_deck_track(Some((&arranged.id, arranged.revision)), "练习.wav", audio.clone(), settings()).unwrap();
    assert_eq!(updated.pack.score.original_key, "C");
    assert_eq!(updated.pack.score.lines, arranged.pack.score.lines);
    assert!(store.bind_deck_track(Some((&arranged.id, arranged.revision)), "过期.wav", audio.clone(), settings()).is_err());
    let invalid = DeckBackingSettings { loop_range: Some((5.0, 3.0)), ..settings() };
    assert!(store.bind_deck_track(None, "无效循环.wav", audio, invalid).is_err());
    assert_eq!(store.search("").unwrap().len(), 2);
}

#[test]
fn edits_chords_on_imported_lyrics_without_splitting_utf16_and_can_undo() {
    let temp = tempfile::tempdir().unwrap();
    let mut store = Library::open(temp.path()).unwrap();
    let score = Score::import_lyrics("🎸今晚的风".as_bytes(), "示例").unwrap();
    let entry = store
        .import(PracticePack {
            score,
            backing: None,
            audio: None,
        })
        .unwrap();
    let id = &entry.id;
    let set = |name: &'static str, position| {
        move |score: &mut Score| {
            score.edit_chord(
                0,
                ChordEdit::Set {
                    name: name.to_owned(),
                    position,
                    before_char: true,
                },
            )
        }
    };
    assert!(store.edit(id, entry.revision, set("G", 1)).is_err());
    let added = store.edit(id, entry.revision, set("G", 2)).unwrap();
    assert!(!added.score.lines[0].chords[0].shape_id.is_empty());
    let updated = store.edit(id, added.revision, set("Am7", 2)).unwrap();
    let chords = &updated.score.lines[0].chords;
    assert_eq!(chords.len(), 1);
    assert_eq!(chords[0].name, "Am7");
    let deleted = store
        .edit(id, updated.revision, |score| {
            score.edit_chord(0, ChordEdit::Remove { chord_index: 0 })
        })
        .unwrap();
    assert!(deleted.score.lines[0].chords.is_empty());
    store
        .move_history(id, deleted.revision, HistoryAction::Undo)
        .unwrap();
    drop(store);
    let store = Library::open(temp.path()).unwrap();
    assert_eq!(store.search("am7").unwrap()[0].id, *id);
    assert_eq!(
        store.load(id).unwrap().pack.score.lines[0].chords[0].position,
        2
    );
}

#[test]
fn persists_edits_indexes_chinese_and_deduplicates_audio() {
    let temp = tempfile::tempdir().unwrap();
    let mut store = Library::open(temp.path()).unwrap();
    let first = store.import(pack()).unwrap();
    let second = store.import(pack()).unwrap();
    assert_ne!(first.id, second.id);
    assert_eq!(fs::read_dir(temp.path().join("assets")).unwrap().count(), 1);
    assert_eq!(store.search("山海之").unwrap().len(), 2);
    assert_eq!(store.search("秋天").unwrap().len(), 2);
    assert_eq!(store.search("am").unwrap().len(), 2);
    assert!(store.search("\" OR *").unwrap().is_empty());
    store
        .edit(&first.id, 0, |score| {
            score.lines[0].edit_text("海边的夜");
            Ok(())
        })
        .unwrap();
    assert!(store.edit(&first.id, 0, |_| Ok(())).is_err());
    drop(store);

    let store = Library::open(temp.path()).unwrap();
    assert_eq!(store.search("今晚的").unwrap()[0].id, second.id);
    assert_eq!(store.search("海边的").unwrap()[0].id, first.id);
    let restored = store.load(&first.id).unwrap();
    assert_eq!(restored.revision, 1);
    assert_eq!(restored.pack.backing.unwrap().base_bpm, 120);
    assert_eq!(restored.pack.audio, pack().audio);
}

#[test]
fn invalid_audio_does_not_add_a_song_or_asset() {
    let temp = tempfile::tempdir().unwrap();
    let mut store = Library::open(temp.path()).unwrap();
    let mut bad = pack();
    bad.audio = Some(b"example junk bytes".to_vec());
    assert!(store.import(bad).is_err());
    assert!(store.search("").unwrap().is_empty());
    assert_eq!(fs::read_dir(temp.path().join("assets")).unwrap().count(), 0);
}

#[test]
fn imports_legacy_snapshot_atomically_and_can_retry_it() {
    let temp = tempfile::tempdir().unwrap();
    let path = temp.path().join("snapshot.db");
    let legacy = Connection::open(&path).unwrap();
    legacy
        .execute_batch(
            "
        CREATE TABLE songs (
            id, title, artist, original_key, selected_key, capo, bpm, category, favorite,
            chord_display_mode, column_mode, show_chord_guide, show_tab_sections,
            updated_at, sort_order, content_json
        );
        CREATE TABLE audio_deck_tracks (id);
        INSERT INTO audio_deck_tracks VALUES ('audio');
    ",
        )
        .unwrap();
    for (id, order, content) in [
        (
            "old1",
            2,
            r#"{"Lines":[{"Text":"长亭外"}],"TabSections":[{"Kind":"Intro","Bars":[]}]}"#,
        ),
        ("old2", 1, "{invalid"),
    ] {
        legacy
            .execute(
                "INSERT INTO songs VALUES (?1, '遗留曲谱', '歌手', 'C', 'D', '2', 96, '弹唱', 1,
             'name', 2, 1, 1, '2026-12-11T00:00:00', ?2, ?3)",
                params![id, order, content],
            )
            .unwrap();
    }
    let mut store = Library::open(&temp.path().join("new")).unwrap();
    assert!(
        store
            .import_legacy_snapshot(&fs::read(&path).unwrap())
            .is_err()
    );
    assert!(store.search("").unwrap().is_empty());

    legacy
        .execute("DELETE FROM songs WHERE id = 'old2'", [])
        .unwrap();
    drop(legacy);
    let bytes = fs::read(&path).unwrap();
    let first = store.import_legacy_snapshot(&bytes).unwrap();
    assert_eq!(
        (first.added, first.skipped, first.backing_tracks),
        (1, 0, 1)
    );
    let repeat = store.import_legacy_snapshot(&bytes).unwrap();
    assert_eq!((repeat.added, repeat.skipped), (0, 1));
    let items = store.search("长亭外").unwrap();
    assert_eq!(items.len(), 1);
    let saved = store.load(&items[0].id).unwrap();
    let json = serde_json::to_value(saved.pack.score).unwrap();
    assert_eq!(json["Favorite"], true);
    assert_eq!(json["TabSections"][0]["Kind"], "Intro");
    assert_eq!(fs::read(path).unwrap(), bytes);
}

#[test]
fn persists_history_reindexes_undo_and_rejects_stale_writes() {
    let temp = tempfile::tempdir().unwrap();
    let mut library = Library::open(temp.path()).unwrap();
    let first = library.import(pack()).unwrap();
    let other = library.import(pack()).unwrap();
    let id = &first.id;
    let lyrics = library
        .edit(id, 0, |score| {
            score.lines[0].edit_text("月光落在琴弦");
            Ok(())
        })
        .unwrap();
    let tab = library
        .edit(id, lyrics.revision, |score| {
            score.edit_tab(TabEdit::AddSection { placement: None })
        })
        .unwrap();
    assert!(tab.history.can_undo && !tab.history.can_redo);
    let mut second_window = Library::open(temp.path()).unwrap();
    let without_tab = library
        .move_history(id, tab.revision, HistoryAction::Undo)
        .unwrap();
    assert!(without_tab.score.tab_sections.is_empty());
    assert!(without_tab.history.can_undo && without_tab.history.can_redo);
    assert!(second_window.edit(id, tab.revision, |_| Ok(())).is_err());
    let original = library
        .move_history(id, without_tab.revision, HistoryAction::Undo)
        .unwrap();
    assert!(!original.history.can_undo && original.history.can_redo);
    assert!(library.search("月光落").unwrap().is_empty());
    assert_eq!(library.search("今晚的").unwrap().len(), 2);
    assert!(!library.load(&other.id).unwrap().history.can_undo);
    drop(second_window);
    drop(library);

    let mut reopened = Library::open(temp.path()).unwrap();
    let current = reopened.load(id).unwrap();
    assert!(current.history.can_redo);
    assert_eq!(current.pack.audio, first.pack.audio);
    let no_op = reopened
        .edit(id, current.revision, |score| {
            score.lines[0].edit_text("今晚的风");
            Ok(())
        })
        .unwrap();
    assert_eq!(no_op.revision, current.revision);
    assert!(no_op.history.can_redo);
    let restored = reopened
        .move_history(id, no_op.revision, HistoryAction::Redo)
        .unwrap();
    assert_eq!(reopened.search("月光落").unwrap()[0].id, *id);
    let replacement = reopened
        .edit(id, restored.revision, |score| {
            score.lines[0].chords[0].name = "Dm".into();
            Ok(())
        })
        .unwrap();
    assert!(!replacement.history.can_redo);
    assert!(
        reopened
            .move_history(id, replacement.revision, HistoryAction::Redo)
            .is_err()
    );
}

#[test]
fn keeps_fifty_undo_steps_and_can_branch_from_oldest_retained_snapshot() {
    let temp = tempfile::tempdir().unwrap();
    let mut library = Library::open(temp.path()).unwrap();
    let id = library.import(pack()).unwrap().id;
    for revision in 0..53 {
        let edit = library
            .edit(&id, revision, |score| {
                score.title = format!("revision {}", revision + 1);
                Ok(())
            })
            .unwrap();
        assert_eq!(edit.revision, revision + 1);
    }
    for revision in 53..103 {
        library
            .move_history(&id, revision, HistoryAction::Undo)
            .unwrap();
    }
    assert!(library.move_history(&id, 103, HistoryAction::Undo).is_err());
    let branch = library
        .edit(&id, 103, |score| {
            assert_eq!(score.title, "revision 3");
            score.title = "branch".into();
            Ok(())
        })
        .unwrap();
    assert!(!branch.history.can_redo);
    let earlier = library
        .move_history(&id, branch.revision, HistoryAction::Undo)
        .unwrap();
    assert_eq!(earlier.score.title, "revision 3");
}

#[test]
fn exports_and_restores_full_library_backup_with_audio_and_history() {
    let source_dir = tempfile::tempdir().unwrap();
    let mut source = Library::open(source_dir.path()).unwrap();
    let imported = source.import(pack()).unwrap();
    let edited = source
        .edit(&imported.id, imported.revision, |score| {
            score.title = "备份测试曲".into();
            Ok(())
        })
        .unwrap();
    assert!(edited.history.can_undo);

    let backup_bytes = source.export_backup().unwrap();

    let target_dir = tempfile::tempdir().unwrap();
    let mut target = Library::open(target_dir.path()).unwrap();
    let replaced = target.import(pack()).unwrap();
    let summary = target.restore_backup(&backup_bytes).unwrap();
    assert_eq!(summary.songs, 1);
    assert_eq!(summary.assets, 1);
    assert!(target.load(&replaced.id).is_err());

    let loaded = target.load(&imported.id).unwrap();
    assert_eq!(loaded.pack.score.title, "备份测试曲");
    assert_eq!(loaded.pack.audio, pack().audio);
    assert!(loaded.history.can_undo);
    let undone = target
        .move_history(&imported.id, loaded.revision, HistoryAction::Undo)
        .unwrap();
    assert_eq!(undone.score.title, pack().score.title);
}

#[test]
fn zip_restore_keeps_displaced_scores_and_audio_recoverable_after_cleanup() {
    let source_dir = tempfile::tempdir().unwrap();
    let source = Library::open(source_dir.path()).unwrap();
    let backup = source.export_backup().unwrap();
    let dir = tempfile::tempdir().unwrap();
    let mut library = Library::open(dir.path()).unwrap();
    let local = library.import(pack()).unwrap();

    library.restore_backup(&backup).unwrap();
    assert_eq!(library.song_count().unwrap(), 0);
    let snapshots = library.list_snapshots().unwrap();
    assert_eq!(snapshots.len(), 1);
    assert_eq!(snapshots[0].kind, "safety");
    let plan = library.preview_media_cleanup().unwrap();
    assert_eq!(plan.files, 0);
    library.cleanup_unused_media(&plan.token).unwrap();
    library.restore_snapshot(&snapshots[0].id).unwrap();
    let restored = library.load(&local.id).unwrap();
    assert_eq!(restored.pack.score.title, pack().score.title);
    assert_eq!(restored.pack.audio, pack().audio);
}

#[test]
fn zip_restore_does_not_write_assets_or_replace_scores_when_snapshot_fails() {
    let source_dir = tempfile::tempdir().unwrap();
    let mut source = Library::open(source_dir.path()).unwrap();
    source.import(pack()).unwrap();
    let backup = source.export_backup().unwrap();
    let dir = tempfile::tempdir().unwrap();
    let mut library = Library::open(dir.path()).unwrap();
    let local = library.import(PracticePack {
        score: pack().score,
        audio: None,
        backing: None,
    }).unwrap();
    fs::write(dir.path().join("snapshots"), b"not a directory").unwrap();

    let error = library.restore_backup(&backup).unwrap_err();
    assert!(error.to_string().contains("安全快照"));
    assert_eq!(library.song_count().unwrap(), 1);
    assert!(library.load(&local.id).is_ok());
    assert_eq!(fs::read_dir(dir.path().join("assets")).unwrap().count(), 0);
}

#[test]
fn rejects_corrupted_backup_without_modifying_existing_library() {
    let dir = tempfile::tempdir().unwrap();
    let mut library = Library::open(dir.path()).unwrap();
    let imported = library.import(pack()).unwrap();

    assert!(library.restore_backup(b"not a zip archive").is_err());
    assert!(library.list_snapshots().unwrap().is_empty());

    let loaded = library.load(&imported.id).unwrap();
    assert_eq!(loaded.pack.score.title, pack().score.title);
}

#[test]
fn reimport_refuses_a_damaged_same_hash_audio_file_without_overwriting_it() {
    let dir = tempfile::tempdir().unwrap();
    let mut library = Library::open(dir.path()).unwrap();
    let original = library.import(pack()).unwrap();
    let path = original.audio_path.unwrap();
    let source_audio = pack().audio.unwrap();
    assert_eq!(fs::read(&path).unwrap(), source_audio);

    let mut corrupt = source_audio;
    *corrupt.last_mut().unwrap() ^= 1;
    fs::write(&path, &corrupt).unwrap();
    let error = library.import(pack()).err().unwrap();
    assert!(error.to_string().contains("音频资源，但内容已损坏"), "{error}");
    assert_eq!(library.song_count().unwrap(), 1);
    assert_eq!(fs::read(path).unwrap(), corrupt);
}

#[test]
fn rehearsal_lookup_is_read_only_and_preserves_request_order() {
    let temp = tempfile::tempdir().unwrap();
    let mut library = Library::open(temp.path()).unwrap();
    let a = library.import(pack()).unwrap();
    let mut other = pack();
    other.score.title = "第二首".into();
    let b = library.import(other).unwrap();
    let missing = "f".repeat(32);
    let titles = library.rehearsal_song_titles(&[b.id.clone(), missing, a.id.clone()]).unwrap();
    assert_eq!(titles, vec![(b.id, "第二首".into()), (a.id.clone(), a.pack.score.title)]);
    assert_eq!(library.score_meta(&a.id).unwrap().revision, a.revision);
    assert!(library.rehearsal_song_titles(&["bad".into()]).is_err());
    assert!(library.rehearsal_song_titles(&vec![a.id; 61]).is_err());
}

#[test]
fn inserts_tab_block_in_a_single_undoable_revision() {
    let temp = tempfile::tempdir().unwrap();
    let mut store = Library::open(temp.path()).unwrap();
    let mut input = pack();
    input.score = decode_json(br#"{"TabSections":[{"Bars":[
      {"ColumnCount":16,"TimeSignature":"6/8","Notes":[{"Column":4,"Fret":"3"}],"ChordMarks":[{"Column":0,"Text":"G"}]},
      {"Notes":[{"Column":1,"Fret":"7"}]}, {"Notes":[{"Column":0,"Fret":"8"}]}, {}
    ]}]}"#).unwrap();
    let song = store.import(input).unwrap();
    let edited = store.edit(&song.id, song.revision, |score| {
        score.edit_tab(serde_json::from_value(serde_json::json!({
            "kind":"duplicateBarBlock","section":0,"startBar":0,"endBar":1,"afterBar":2
        })).unwrap())
    }).unwrap();
    assert_eq!(edited.revision, song.revision + 1);
    let bars = &edited.score.tab_sections[0].bars;
    assert_eq!(bars.len(), 6);
    assert_eq!(&bars[3..5], &song.pack.score.tab_sections[0].bars[..2]);
    let undone = store.move_history(&song.id, edited.revision, HistoryAction::Undo).unwrap();
    assert_eq!(undone.score, song.pack.score);
    let redone = store.move_history(&song.id, undone.revision, HistoryAction::Redo).unwrap();
    assert_eq!(redone.score, edited.score);
}

#[test]
fn missing_backing_asset_still_allows_opening_and_detaching_score() {
    let temp = tempfile::tempdir().unwrap();
    let mut store = Library::open(temp.path()).unwrap();
    let song = store.import(pack()).unwrap();
    let wav = b"RIFF\x24\x00\x00\x00WAVEfmt \x10\x00\x00\x00\x01\x00\x01\x00\x44\xac\x00\x00\x88\x58\x01\x00\x02\x00\x10\x00data\x00\x00\x00\x00".to_vec();
    let attached = store
        .attach_backing(&song.id, song.revision, "demo.wav", wav)
        .unwrap();
    let asset = attached.audio_path.clone().unwrap();
    fs::remove_file(&asset).unwrap();

    // Workspace open and duplicate still work even though backing audio file is missing on disk.
    let reopened = store.load_for_playback(&song.id).unwrap();
    assert_eq!(reopened.pack.score.title, song.pack.score.title);
    assert!(store.load(&song.id).is_err());
    let duplicated = store.duplicate_score(&song.id, reopened.revision).unwrap();
    assert!(duplicated.pack.score.title.contains("副本"));
    let detached = store.detach_backing(&song.id, reopened.revision).unwrap();
    assert!(detached.audio_path.is_none());
}

#[test]
fn safety_snapshot_rotation_never_deletes_manual_snapshots() {
    let temp = tempfile::tempdir().unwrap();
    let mut store = Library::open(temp.path()).unwrap();
    let song = store.import(pack()).unwrap();
    let manual = store.create_manual_snapshot().unwrap();
    for step in 0..17 {
        let current = store.load_for_playback(&song.id).unwrap();
        store.restore_snapshot(&manual.id).unwrap();
        let latest = store.load_for_playback(&current.id).unwrap();
        let _ = store.edit(&current.id, latest.revision, |score| {
            score.title = format!("里程碑 {step}");
            Ok::<_, &str>(())
        });
    }
    let snapshots = store.list_snapshots().unwrap();
    assert!(
        snapshots.iter().any(|snap| snap.id == manual.id && snap.kind == "manual"),
        "manual snapshot was evicted by safety snapshot rotation"
    );
    let safety_count = snapshots.iter().filter(|snap| snap.kind == "safety").count();
    assert!(safety_count <= 15);
}

#[test]
fn legacy_migration_handles_long_non_ascii_notebook_id_without_panicking() {
    let temp = tempfile::tempdir().unwrap();
    let legacy_dir = temp.path().join("legacy");
    fs::create_dir_all(&legacy_dir).unwrap();
    let long_chinese_id = "指板笔记".repeat(30); // 360 UTF-8 bytes
    let library_json = serde_json::json!({
        "Songs": [{"Title": "旧谱", "Lines": [{"Text": "一句"}]}],
        "TheoryNotes": [{
            "Id": long_chinese_id,
            "Title": "长编号卡片",
            "Tag": "CAGED",
            "Content": "内容",
            "Root": 0,
            "Scale": "major",
            "Layer": "scale"
        }]
    });
    fs::write(
        legacy_dir.join("library.json"),
        serde_json::to_vec(&library_json).unwrap(),
    )
    .unwrap();
    let dest = temp.path().join("dest");
    let mut store = Library::open(&dest).unwrap();
    let report = store.migrate_legacy_directory(&legacy_dir, None, |_| None).unwrap();
    assert_eq!(report.songs_added, 1);
    assert_eq!(report.notebook_cards_merged, 1);
    let cards = store.theory_notebook().unwrap();
    assert_eq!(cards.len(), 1);
    assert!(cards[0].id.len() <= 256);
}

#[test]
fn search_with_options_filters_backing_and_sorts_in_sqlite() {
    let temp = tempfile::tempdir().unwrap();
    let mut store = Library::open(temp.path()).unwrap();

    let mut s1 = pack();
    s1.score.title = "Bravo".into();
    s1.audio = None;
    s1.backing = None;
    let mut s2 = pack();
    s2.score.title = "Alpha".into();
    let mut s3 = pack();
    s3.score.title = "Charlie".into();
    s3.audio = None;
    s3.backing = None;

    store.import(s1).unwrap();
    store.import(s2).unwrap();
    store.import(s3).unwrap();

    let counts = store.category_counts().unwrap();
    let total_backing: i64 = counts.iter().map(|c| c.backing).sum();
    assert_eq!(total_backing, 1, "whole-library backing count should come from SQLite");

    let backing_only = store
        .search_with_options("", false, true, None, stringnote_library::LibrarySort::Recent)
        .unwrap();
    assert_eq!(backing_only.len(), 1);
    assert_eq!(backing_only[0].title, "Alpha");

    let by_title: Vec<_> = store
        .search_with_options("", false, false, None, stringnote_library::LibrarySort::TitleAsc)
        .unwrap()
        .into_iter()
        .map(|s| s.title)
        .collect();
    assert_eq!(by_title, vec!["Alpha", "Bravo", "Charlie"]);

    let backing_first: Vec<_> = store
        .search_with_options("", false, false, None, stringnote_library::LibrarySort::BackingFirst)
        .unwrap()
        .into_iter()
        .map(|s| s.title)
        .collect();
    assert_eq!(backing_first[0], "Alpha");
}

#[test]
fn unchanged_header_keeps_revision_and_redo_branch() {
    let dir = tempfile::tempdir().unwrap();
    let mut store = Library::open(dir.path()).unwrap();
    let song = store.import(pack()).unwrap();
    let id = &song.id;
    let (bpm, _) = store
        .edit_header(id, song.revision, ScoreHeaderEdit::Bpm { value: 100 })
        .unwrap();
    let (capo, _) = store
        .edit_header(id, bpm.revision, ScoreHeaderEdit::Capo { fret: 3 })
        .unwrap();
    let (key, _) = store
        .edit_header(id, capo.revision, ScoreHeaderEdit::OriginalKey { value: "E♭".into() })
        .unwrap();
    let undo = store.move_history(id, key.revision, HistoryAction::Undo).unwrap();
    for edit in [
        ScoreHeaderEdit::Bpm { value: 100 },
        ScoreHeaderEdit::Capo { fret: 3 },
        ScoreHeaderEdit::SelectedKey { value: " ".into() },
    ] {
        let (unchanged, _) = store.edit_header(id, undo.revision, edit).unwrap();
        assert_eq!(unchanged.revision, undo.revision);
        assert!(unchanged.history.can_redo);
    }
    let redo = store.move_history(id, undo.revision, HistoryAction::Redo).unwrap();
    let (same, _) = store
        .edit_header(id, redo.revision, ScoreHeaderEdit::OriginalKey { value: "E♭".into() })
        .unwrap();
    assert_eq!(same.revision, redo.revision);
    assert_eq!(same.score, store.load(id).unwrap().pack.score);
}

#[test]
#[ignore = "local timing baseline on synthetic data"]
fn measure_large_score_header_edits() {
    let dir = tempfile::tempdir().unwrap();
    let mut store = Library::open(dir.path()).unwrap();
    let mut source = pack();
    let mut json = serde_json::to_value(&source.score).unwrap();
    let line = json["Lines"][0].clone();
    json["Lines"] = serde_json::Value::Array(vec![line; 1000]);
    source.score = decode_json(&serde_json::to_vec(&json).unwrap()).unwrap();
    let song = store.import(source).unwrap();
    let mut revision = song.revision;
    let start = std::time::Instant::now();
    for value in 100..120 {
        let (state, _) = store
            .edit_header(&song.id, revision, ScoreHeaderEdit::Bpm { value })
            .unwrap();
        assert_eq!(state.revision, revision + 1);
        revision = state.revision;
    }
    eprintln!("1000 lines, 20 header edits: {:?}", start.elapsed());
}

#[test]
fn bpm_history_restores_only_automatic_changes() {
    let dir = tempfile::tempdir().unwrap();
    let mut store = Library::open(dir.path()).unwrap();
    let mut source = pack();
    source
        .score
        .edit_header(ScoreHeaderEdit::Bpm { value: 120 })
        .unwrap();
    let song = store.import(source).unwrap();
    let id = &song.id;
    let (state, _) = store
        .edit_header(id, song.revision, ScoreHeaderEdit::Bpm { value: 90 })
        .unwrap();
    drop(store);
    let mut store = Library::open(dir.path()).unwrap();
    let undo = store
        .move_history(id, state.revision, HistoryAction::Undo)
        .unwrap();
    assert_eq!(undo.score.bpm(), Some(120));
    assert_eq!(store.load(id).unwrap().pack.backing.unwrap().base_bpm, 120);
    let redo = store
        .move_history(id, undo.revision, HistoryAction::Redo)
        .unwrap();
    assert_eq!(store.load(id).unwrap().pack.backing.unwrap().base_bpm, 90);
    let (rev, _) = store
        .save_practice_settings(id, redo.revision, 88, 1.5, None, None)
        .unwrap();
    let undo = store.move_history(id, rev, HistoryAction::Undo).unwrap();
    assert_eq!(store.load(id).unwrap().pack.backing.unwrap().base_bpm, 88);
    let redo = store
        .move_history(id, undo.revision, HistoryAction::Redo)
        .unwrap();
    assert_eq!(store.load(id).unwrap().pack.backing.unwrap().base_bpm, 88);
    let (state, _) = store
        .edit_header(id, redo.revision, ScoreHeaderEdit::Bpm { value: 88 })
        .unwrap();
    let (state, _) = store
        .edit_header(id, state.revision, ScoreHeaderEdit::Bpm { value: 95 })
        .unwrap();
    let replacement = store
        .attach_backing(id, state.revision, "new.wav", pack().audio.unwrap())
        .unwrap();
    store
        .move_history(id, replacement.revision, HistoryAction::Undo)
        .unwrap();
    assert_eq!(store.load(id).unwrap().pack.backing.unwrap().base_bpm, 95);
}

#[test]
fn bpm_history_drops_replaced_steps_and_keeps_old_snapshots_readable() {
    let dir = tempfile::tempdir().unwrap();
    let mut store = Library::open(dir.path()).unwrap();
    let mut source = pack();
    source
        .score
        .edit_header(ScoreHeaderEdit::Bpm { value: 120 })
        .unwrap();
    let song = store.import(source).unwrap();
    let id = &song.id;
    let (state, _) = store
        .edit_header(id, song.revision, ScoreHeaderEdit::Bpm { value: 90 })
        .unwrap();
    let (rev, _) = store
        .save_practice_settings(id, state.revision, 90, 1.5, None, None)
        .unwrap();
    let (undo, backing) = store
        .move_history_with_backing(id, rev, HistoryAction::Undo)
        .unwrap();
    let backing = backing.unwrap();
    assert_eq!(backing.base_bpm, 120);
    assert_eq!(backing.sync_offset_sec, 1.5);
    let (branch, _) = store
        .edit_header(id, undo.revision, ScoreHeaderEdit::Bpm { value: 105 })
        .unwrap();
    assert!(!branch.history.can_redo);
    let (undo, backing) = store
        .move_history_with_backing(id, branch.revision, HistoryAction::Undo)
        .unwrap();
    assert_eq!(backing.unwrap().base_bpm, 120);
    drop(store);

    // Reproduce a pre-extension schema using only this disposable test library.
    let db = Connection::open(dir.path().join("stringnote.db")).unwrap();
    db.execute_batch("DROP TABLE history_bpm").unwrap();
    drop(db);
    let mut store = Library::open(dir.path()).unwrap();
    let (redo, backing) = store
        .move_history_with_backing(id, undo.revision, HistoryAction::Redo)
        .unwrap();
    assert_eq!(redo.score.bpm(), Some(105));
    assert_eq!(backing.unwrap().base_bpm, 120);
}

#[test]
fn c6_asset_management_duplicate_import_rebind_cleanup_backup_and_legacy_roundtrip() {
    let dir = tempfile::tempdir().unwrap();
    let mut store = Library::open(dir.path()).unwrap();

    let shared_audio = b"RIFF\x24\x00\x00\x00WAVEfmt \x10\x00\x00\x00\x01\x00\x01\x00\x44\xac\x00\x00\x88\x58\x01\x00\x02\x00\x10\x00data\x08\x00\x00\x00\x01\x02\x03\x04\x05\x06\x07\x08".to_vec();
    let unique_audio = b"RIFF\x24\x00\x00\x00WAVEfmt \x10\x00\x00\x00\x01\x00\x01\x00\x44\xac\x00\x00\x88\x58\x01\x00\x02\x00\x10\x00data\x08\x00\x00\x00\x09\x08\x07\x06\x05\x04\x03\x02".to_vec();
    let rebind_audio = b"RIFF\x24\x00\x00\x00WAVEfmt \x10\x00\x00\x00\x01\x00\x01\x00\x44\xac\x00\x00\x88\x58\x01\x00\x02\x00\x10\x00data\x08\x00\x00\x00\x11\x22\x33\x44\x55\x66\x77\x88".to_vec();

    // 1. C6-2 Duplicate imports (same title different content, practice pack with shared audio):
    //    must create distinct IDs and NEVER silently overwrite existing songs.
    let first = store
        .import(PracticePack {
            score: decode_json(r#"{"Title":"晴天","Artist":"周杰伦","Category":"弹唱","Lines":[{"Text":"版本一"}]}"#.as_bytes()).unwrap(),
            backing: Some(BackingMetadata { base_bpm: 92, ..BackingMetadata::default() }),
            audio: Some(shared_audio.clone()),
        })
        .unwrap();
    let second = store
        .import(PracticePack {
            score: decode_json(r#"{"Title":"晴天","Artist":"指弹改编","Category":"指弹","Lines":[{"Text":"版本二"}]}"#.as_bytes()).unwrap(),
            backing: Some(BackingMetadata { base_bpm: 96, ..BackingMetadata::default() }),
            audio: Some(shared_audio.clone()),
        })
        .unwrap();
    assert_ne!(first.id, second.id, "duplicate-title import must keep both songs with distinct IDs");
    assert_eq!(first.audio_path, second.audio_path, "identical backing audio should share content-addressed asset");
    assert_eq!(store.load(&first.id).unwrap().pack.score.lines[0].text, "版本一");
    assert_eq!(store.load(&second.id).unwrap().pack.score.lines[0].text, "版本二");

    // 2. C6-3 Shared audio references & snapshot protection during cleanup preview + execute.
    let orphan_song = store
        .import(PracticePack {
            score: decode_json(r#"{"Title":"临时曲","Category":"弹唱","Lines":[{"Text":"独有伴奏"}]}"#.as_bytes()).unwrap(),
            backing: Some(BackingMetadata { base_bpm: 100, ..BackingMetadata::default() }),
            audio: Some(unique_audio.clone()),
        })
        .unwrap();
    let detached_first = store.detach_backing(&first.id, first.revision).unwrap();
    assert_eq!(
        store.preview_media_cleanup().unwrap().files,
        0,
        "shared audio still referenced by second song must not be offered for cleanup"
    );
    let snap = store.create_manual_snapshot().unwrap();
    store.delete_score(&second.id, second.revision).unwrap();
    assert_eq!(
        store.preview_media_cleanup().unwrap().files,
        0,
        "shared audio still referenced by historical snapshot must remain protected"
    );
    store.detach_backing(&orphan_song.id, orphan_song.revision).unwrap();
    // Create a fresh unique song AFTER snapshot so its detached audio is genuinely unreferenced everywhere.
    let post_snap = store
        .import(PracticePack {
            score: decode_json(r#"{"Title":"快照后临时曲","Category":"弹唱","Lines":[{"Text":"可清理"}]}"#.as_bytes()).unwrap(),
            backing: Some(BackingMetadata { base_bpm: 108, ..BackingMetadata::default() }),
            audio: Some(rebind_audio.clone()),
        })
        .unwrap();
    store.detach_backing(&post_snap.id, post_snap.revision).unwrap();
    let preview = store.preview_media_cleanup().unwrap();
    assert_eq!(preview.files, 1, "only post-snapshot unreferenced audio may be cleaned");
    assert!(store.cleanup_unused_media("stale-token").is_err());
    let cleaned = store.cleanup_unused_media(&preview.token).unwrap();
    assert_eq!((cleaned.files, cleaned.failed), (1, 0));
    assert!(first.audio_path.as_ref().unwrap().is_file(), "snapshot-referenced shared audio must remain on disk");

    // 3. Missing backing file on disk -> score stays loadable via load_for_playback; rebind restores full pack.
    let rebound_base = store
        .attach_backing(&detached_first.id, detached_first.revision, "rebound.wav", rebind_audio.clone())
        .unwrap();
    let missing_path = rebound_base.audio_path.clone().unwrap();
    fs::remove_file(&missing_path).unwrap();
    assert!(store.load_for_playback(&rebound_base.id).is_ok());
    let missing_err = store.load(&rebound_base.id).err().expect("missing backing must fail full load");
    assert!(!missing_err.is::<stringnote_library::ScoreNotFoundError>());
    let rebound = store
        .attach_backing(&rebound_base.id, rebound_base.revision, "fixed.wav", unique_audio.clone())
        .unwrap();
    assert_eq!(store.load(&rebound.id).unwrap().pack.audio.as_deref(), Some(unique_audio.as_slice()));

    // 4. Full backup ZIP export -> restore into fresh isolated library + legacy JSON roundtrip.
    let backup = store.export_backup().unwrap();
    let restored_dir = tempfile::tempdir().unwrap();
    let mut restored = Library::open(restored_dir.path()).unwrap();
    let summary = restored.restore_backup(&backup).unwrap();
    assert_eq!(summary.songs, 3);
    assert_eq!(restored.load(&rebound.id).unwrap().pack.audio.as_deref(), Some(unique_audio.as_slice()));

    // Restore original snapshot in original library and confirm shared audio from snapshot is still intact!
    store.restore_snapshot(&snap.id).unwrap();
    assert_eq!(store.load(&second.id).unwrap().pack.audio.as_deref(), Some(shared_audio.as_slice()));

    // Legacy JSON import roundtrip keeps existing songs untouched and deduplicates only by legacy_id.
    let legacy_json = serde_json::to_vec(&serde_json::json!({
        "Songs": [
            { "Id": "legacy-1", "Title": "晴天", "Artist": "旧版曲库", "Category": "弹唱", "Lines": [{ "Text": "旧版歌词" }] }
        ]
    }))
    .unwrap();
    let imp1 = restored.import_legacy_json(&legacy_json).unwrap();
    let imp2 = restored.import_legacy_json(&legacy_json).unwrap();
    assert_eq!((imp1.added, imp1.skipped), (1, 0));
    assert_eq!((imp2.added, imp2.skipped), (0, 1));
    assert_eq!(restored.search("晴天").unwrap().len(), 2, "legacy import must not overwrite existing same-title song");
}
