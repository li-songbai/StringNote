use stringnote_score::{
    ChordEdit, Score, Transpose, decode_score_file, identify_chord, saved_chord_fingering,
    score_chord_voicings,
};

#[test]
fn recognises_add9_and_sus2_without_guessing_an_inversion() {
    assert_eq!(identify_chord(&[48, 52, 55, 62, 64]), ["Cadd9"]); // x32030
    assert_eq!(identify_chord(&[48, 52, 55, 62, 67]), ["Cadd9"]); // x32033
    assert_eq!(identify_chord(&[48, 50, 55, 62, 67]), ["Csus2", "Gsus4/C"]); // x30033
    assert_eq!(identify_chord(&[45, 52, 55, 60, 64]), ["Am7", "C6/A"]);
    assert!(identify_chord(&[52, 64]).is_empty());
    assert!(identify_chord(&[]).is_empty());
    assert_eq!(
        identify_chord(&[50, 57, 62, 67]),
        ["Dsus4", "Gsus2/D"]
    );
    assert_eq!(identify_chord(&[38, 47, 50, 56, 59, 64]), ["E7/D"]); // Drop D
    assert!(!score_chord_voicings("Cadd9").is_empty());
    assert!(!score_chord_voicings("Gsus2/D").is_empty());
    assert!(score_chord_voicings("Fmaj7#11").is_empty());
}

#[test]
fn local_fingering_is_lossless_and_changes_only_the_requested_placement() {
    let demo = br#"{
      "Title":"Fixture", "SelectedKey":"C", "Lines":[{"Text":"abcd","Chords":[
        {"Name":"Cadd9","Position":0,"ShapeId":"Cadd9"},
        {"Name":"Cadd9","Position":1,"ShapeId":"Cadd9"},
        {"Name":"Fmaj7#11","Position":2,"ShapeId":""}
      ]}]
    }"#;
    let mut score = decode_score_file(demo).unwrap();
    let grip = [None, Some(3), Some(2), Some(0), Some(3), Some(3)];
    let edit = |index, label: &str| ChordEdit::SetLocalFingering {
        chord_index: index,
        expected_name: label.into(),
        expected_position: index as i32,
        expected_before_char: false,
        expected_shape_id: if index < 2 { "Cadd9".into() } else { String::new() },
        frets: grip,
        fingers: [4, 2, 1, 4, 3, 4],
    };
    assert!(score.edit_chord(0, edit(0, "C7")).is_err());
    let mut stale = edit(0, "Cadd9");
    if let ChordEdit::SetLocalFingering { chord_index, .. } = &mut stale { *chord_index = 1; }
    assert!(score.edit_chord(0, stale).is_err());
    assert_eq!(score, decode_score_file(demo).unwrap());
    score.edit_chord(0, edit(0, "Cadd9")).unwrap();
    let chosen = &score.lines[0].chords;
    assert_eq!(chosen[0].shape_id, "pinned:x-3-2-0-3-3:021034");
    assert_eq!(chosen[1].shape_id, "Cadd9");
    assert_eq!(saved_chord_fingering("Cadd9", &chosen[0].shape_id), Some(grip));
    assert!(saved_chord_fingering("Cadd9", "pinned:0-0-0-0-0-25:000004").is_none());
    assert!(saved_chord_fingering("Cadd9", "pinned:x-x-x-x-x-x:000000").is_none());
    score.edit_chord(0, edit(2, "Fmaj7#11")).unwrap();
    assert_eq!(score.lines[0].chords[2].name, "Fmaj7#11");
    assert_eq!(score.lines[0].chords[2].position, 2);
    score.optimize_chord_voicings();
    assert!(score.lines[0].chords[0].shape_id.starts_with("pinned:"));
    assert!(score.lines[0].chords[2].shape_id.starts_with("pinned:"));
    let bytes = serde_json::to_vec(&score).unwrap();
    let mut reopened: Score = decode_score_file(&bytes).unwrap();
    assert_eq!(reopened, score);
    reopened.transpose(Transpose::Semitones { amount: 2 }).unwrap();
    assert_eq!(reopened.lines[0].chords[0].name, "Dadd9");
    assert!(!reopened.lines[0].chords[0].shape_id.starts_with("pinned:"));
    assert_eq!(reopened.lines[0].chords[2].name, "Gmaj7#11");
    assert!(reopened.lines[0].chords[2].shape_id.is_empty());
    assert!(!reopened.lines[0].chords[2].before_char);
}
