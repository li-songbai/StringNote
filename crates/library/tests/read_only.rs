use stringnote_library::Library;
use stringnote_score::{PracticePack, Score};

#[test]
fn old_copy_is_readable_and_exportable_but_cannot_be_mutated() {
    let source = tempfile::tempdir().unwrap();
    let mut writable = Library::open(source.path()).unwrap();
    let entry = writable
        .import(PracticePack {
            score: Score::new_lyric_score(),
            audio: None,
            backing: None,
        })
        .unwrap();
    drop(writable);

    let mut copy = Library::open_read_only(source.path()).unwrap();
    assert!(copy.is_read_only());
    assert_eq!(copy.song_count().unwrap(), 1);
    assert_eq!(copy.load_for_playback(&entry.id).unwrap().revision, 0);
    assert!(copy.list_snapshots().unwrap().is_empty());
    assert!(!source.path().join("snapshots").exists());
    assert!(copy.create_manual_snapshot().unwrap_err().to_string().contains("只读"));
    assert!(copy.maybe_create_auto_snapshot().unwrap().is_none());
    assert!(copy.delete_score(&entry.id, 0).unwrap_err().to_string().contains("只读"));
    assert!(copy.create_category("不可写").unwrap_err().to_string().contains("只读"));
    assert!(copy.cleanup_unused_media("fake").err().unwrap().to_string().contains("只读"));
    assert!(copy.restore_backup(&[]).unwrap_err().to_string().contains("只读"));
    let backup = copy.export_backup().unwrap();
    drop(copy);

    let recovered = tempfile::tempdir().unwrap();
    let mut restored = Library::open(recovered.path()).unwrap();
    assert_eq!(restored.restore_backup(&backup).unwrap().songs, 1);
    let original = Library::open_existing(source.path()).unwrap();
    assert_eq!(original.song_count().unwrap(), 1);
    assert!(!original.categories().unwrap().iter().any(|name| name == "不可写"));
}

#[test]
fn opening_a_missing_routed_database_never_creates_a_replacement() {
    let parent = tempfile::tempdir().unwrap();
    let missing = parent.path().join("removed-drive");
    assert!(Library::open_existing(&missing).is_err());
    assert!(Library::open_read_only(&missing).is_err());
    assert!(!missing.exists());
}
