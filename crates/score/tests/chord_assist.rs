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

    let f_sharp_m11 = score_chord_voicings("F#m11");
    assert!(!f_sharp_m11.is_empty());
    assert_eq!(f_sharp_m11[0].frets, [Some(2), None, Some(2), Some(2), Some(0), Some(0)]);
    assert_eq!(score_chord_voicings("#Fm7-4")[0].frets, f_sharp_m11[0].frets);
    for chord in ["Bm11", "A11", "Cmaj11", "Cadd11", "Cmadd11", "B9sus4", "E13", "Em13", "Cmaj13", "C6/9", "bEm7-5", "#G7"] {
        assert!(!score_chord_voicings(chord).is_empty(), "{chord}");
    }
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
    assert!(saved_chord_fingering("Cadd9", "pinned:0-0-0-0-0-37:000004").is_none());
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


#[test]
fn append_keeps_a_source_local_diagram_without_replacing_a_same_named_destination() {
    let mut target = decode_score_file(br#"{"Title":"Target","SelectedKey":"C","Bpm":100,
      "Lines":[{"Text":"a","Chords":[{"Name":"Fmaj7#11","ShapeId":"custom:C:Fmaj7#11"}]}],
      "CustomChordPalette":[{"key":"C","name":"Fmaj7#11","frets":[null,1,2,3,4,5]}]}"#).unwrap();
    let source = decode_score_file(r#"{"Title":"Source","SelectedKey":"C","Bpm":87,
      "Lines":[{"Text":"好🎵啊","PartTitle":"副歌","RepeatCount":2,"Chords":[
        {"Name":"Fmaj7#11","Position":3,"BeforeChar":true,"ShapeId":"custom:C:Fmaj7#11"},
        {"Name":"G/B","Position":0,"ShapeId":"G/B"},
        {"Name":"Cadd9","Position":4,"ShapeId":"pinned:x-3-2-0-3-3:021034"},
        {"Name":"Dm","Position":1,"ShapeId":"custom:C:Dm"}
      ]}],"TabSections":[{"Kind":"Interlude","InsertAfterLineIndex":0,"TimeSignature":"6/8","Bars":[{
         "ColumnCount":12,"PickupTicks":480,"RepeatStart":true,"Notes":[{"Column":0,"StringIndex":0,"Fret":"2"}]
      }]}],
      "CustomChordPalette":[false,{"key":"C","name":"Fmaj7#11","frets":[null,null,3,4,5,25],"fingers":[0,0,1,2,3,4]}]}"#.as_bytes()).unwrap();
    let original = serde_json::to_value(&target).unwrap();
    target.append_score_content(source, false).unwrap();
    let saved = serde_json::to_value(&target).unwrap();
    assert_eq!(saved["CustomChordPalette"], original["CustomChordPalette"]);
    assert_eq!(saved["Lines"][0], original["Lines"][0]);
    assert_eq!(saved["Bpm"], 100);
    assert_eq!(saved["Lines"][1]["RepeatCount"], 2);
    assert_eq!(saved["TabSections"][0]["InsertAfterLineIndex"], 1);
    assert_eq!(saved["TabSections"][0]["TimeSignature"], "6/8");
    assert_eq!(saved["TabSections"][0]["Bars"][0]["PickupTicks"], 480);
    assert_eq!(saved["TabSections"][0]["Bars"][0]["RepeatStart"], true);
    let chords = &target.lines[1].chords;
    assert_eq!((chords[0].position, chords[0].before_char), (3, true));
    assert_eq!(chords[0].shape_id, "pinned:x-x-3-4-5-25:001234");
    assert_eq!(saved_chord_fingering("Fmaj7#11", &chords[0].shape_id), Some([None, None, Some(3), Some(4), Some(5), Some(25)]));
    assert_eq!(chords[1].shape_id, "G/B");
    assert_eq!(chords[2].shape_id, "pinned:x-3-2-0-3-3:021034");
    assert_eq!(chords[3].name, "Dm");
    assert!(chords[3].shape_id.is_empty());
    let reopened = decode_score_file(&serde_json::to_vec(&target).unwrap()).unwrap();
    assert_eq!(reopened, target);
}
