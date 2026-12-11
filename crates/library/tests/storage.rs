use rusqlite::{Connection, params};
use std::fs;
use stringnote_library::{HistoryAction, Library};
use stringnote_score::{BackingMetadata, ChordEdit, PracticePack, Score, TabEdit, decode_json};

fn pack() -> PracticePack {
    PracticePack {
        score: decode_json(r#"{"Title":"山海之间","Artist":"陈旧","Category":"指弹","Lines":[{"Text":"今晚的风","AltLyrics":["秋天"],"Chords":[{"Name":"Am","Position":1}]}]}"#.as_bytes()).unwrap(),
        backing: Some(BackingMetadata { base_bpm: 120, ..BackingMetadata::default() }),
        audio: Some(b"RIFF\x00\x00\x00\x00WAVE".to_vec()),
    }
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
            .save_practice_settings(id, entry.revision, 90, 0.0, Some((4.0, 3.0)))
            .is_err()
    );
    let (revision, _) = store
        .save_practice_settings(id, entry.revision, 90, -0.1234, Some((1.0, 3.0)))
        .unwrap();
    assert_eq!(revision, entry.revision + 1);
    assert!(
        store
            .save_practice_settings(id, entry.revision, 80, 0.0, None)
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
    assert_eq!(reopened.sync_offset_sec, -0.123);
    assert_eq!(
        (reopened.loop_a_sec, reopened.loop_b_sec),
        (Some(1.0), Some(3.0))
    );
    let (_, cleared) = store
        .save_practice_settings(id, revision, 90, 0.0, None)
        .unwrap();
    assert_eq!((cleared.loop_a_sec, cleared.loop_b_sec), (None, None));
}

#[test]
fn attaches_audio_to_existing_score_and_rejects_stale_replacement() {
    let temp = tempfile::tempdir().unwrap();
    let mut store = Library::open(temp.path()).unwrap();
    let mut original = pack();
    original.audio = None;
    original.backing = None;
    let entry = store.import(original).unwrap();
    let audio = pack().audio.unwrap();
    let updated = store
        .attach_backing(&entry.id, entry.revision, "伴奏.wav", audio.clone())
        .unwrap();
    assert_eq!(updated.revision, entry.revision + 1);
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
            score.edit_tab(TabEdit::AddSection)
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
fn rejects_corrupted_backup_without_modifying_existing_library() {
    let dir = tempfile::tempdir().unwrap();
    let mut library = Library::open(dir.path()).unwrap();
    let imported = library.import(pack()).unwrap();

    assert!(library.restore_backup(b"not a zip archive").is_err());

    let loaded = library.load(&imported.id).unwrap();
    assert_eq!(loaded.pack.score.title, pack().score.title);
}
