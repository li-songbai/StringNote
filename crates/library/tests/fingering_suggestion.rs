use stringnote_library::{Library, LibraryCustomChord};

#[test]
fn suggestions_persist_without_replacing_the_library_default() {
    let directory = tempfile::tempdir().unwrap();
    let mut library = Library::open(directory.path()).unwrap();
    let original = LibraryCustomChord {
        key: "C".into(),
        name: "Cadd9".into(),
        frets: Some([None, Some(3), Some(2), Some(0), Some(3), Some(0)]),
        fingers: None,
        suggestion_only: false,
    };
    library.upsert_custom_chord(original.clone()).unwrap();
    let mut other = original.clone();
    other.name = "cadd9".into();
    other.frets.as_mut().unwrap()[5] = Some(3);
    assert!(library.add_custom_fingering_suggestion(other.clone()).is_err());
    assert_eq!(library.custom_chords().unwrap(), [original]);
    other.key = "G".into();
    assert!(library.add_custom_fingering_suggestion(other).unwrap()[1].suggestion_only);
    drop(library);
    let reopened = Library::open(directory.path()).unwrap().custom_chords().unwrap();
    assert_eq!(reopened.len(), 2);
    assert!(!reopened[0].suggestion_only);
    assert!(reopened[1].suggestion_only);
    assert!(serde_json::to_value(&reopened[0]).unwrap().get("suggestionOnly").is_none());
    assert_eq!(serde_json::to_value(&reopened[1]).unwrap()["suggestionOnly"], true);
}
