use serde_json::Value;
use stringnote_score::{Score, Transpose, decode_json};

fn score() -> Score {
    decode_json(
        r#"{
        "Title":"移调测试","OriginalKey":"C","SelectedKey":"C","Capo":"2",
        "Lines":[
            {"Text":"春🎸风走过小镇","Chords":[
                {"Name":"C/E","Position":0,"BeforeChar":true,"ShapeId":"C/E"},
                {"Name":"Am7","Position":3,"ShapeId":"Am7"},
                {"Name":"B♭M7/F","Position":4},
                {"Name":"C6/9","Position":5},
                {"Name":"N.C.","Position":6}
            ]},
            {"Text":"下一句","Chords":[{"Name":"C/E","Position":0,"ShapeId":"C/E"}]}
        ],
        "TabSections":[{"Kind":"Intro","Bars":[{"Notes":[{"Column":0,"StringIndex":0,"Fret":"5"}],
            "ChordMarks":[{"Column":0,"Text":"C"}]}]}]
    }"#
        .as_bytes(),
    )
    .unwrap()
}

#[test]
fn moves_lyric_roots_and_slash_basses_and_preserves_tab_capo_and_anchors() {
    let mut score = score();
    let baseline = serde_json::to_value(&score).unwrap();
    score
        .transpose(Transpose::Keys {
            from_key: "C".into(),
            to_key: "g 大调".into(),
        })
        .unwrap();
    assert_eq!(score.selected_key, "G");
    assert_eq!(score.original_key, "C");
    let chords = &score.lines[0].chords;
    assert_eq!(
        chords
            .iter()
            .map(|chord| chord.name.as_str())
            .collect::<Vec<_>>(),
        ["G/B", "Em7", "Fmaj7/C", "G6/9", "N.C."]
    );
    assert_eq!(
        chords
            .iter()
            .map(|chord| chord.position)
            .collect::<Vec<_>>(),
        [0, 3, 4, 5, 6]
    );
    assert!(chords[0].before_char);
    assert_eq!(chords[0].shape_id, "G/B");
    assert_eq!(score.lines[1].chords[0].shape_id, chords[0].shape_id);
    assert!(chords[3].shape_id.is_empty());
    let output = serde_json::to_value(&score).unwrap();
    assert_eq!(output["Capo"], baseline["Capo"]);
    assert_eq!(output["TabSections"], baseline["TabSections"]);
}

#[test]
fn semitone_moves_prefer_target_key_accidentals_and_support_minor_keys() {
    let mut score = score();
    score.transpose(Transpose::Semitones { amount: 1 }).unwrap();
    assert_eq!(score.selected_key, "Db");
    assert_eq!(score.lines[0].chords[0].name, "Db/F");
    assert_eq!(score.lines[0].chords[1].name, "Bbm7");
    score.selected_key = "Am".into();
    score
        .transpose(Transpose::Semitones { amount: -2 })
        .unwrap();
    assert_eq!(score.selected_key, "Gm");
    assert_eq!(score.lines[0].chords[0].name, "B/Eb");
    let mut old: Score = decode_json(br#"{"Lines":[{"Chords":[{"Name":"C"}]}]}"#).unwrap();
    old.transpose(Transpose::Semitones { amount: -1 }).unwrap();
    assert_eq!(old.selected_key, "B");
    assert_eq!(old.lines[0].chords[0].name, "B");
}

#[test]
fn prefix_accidental_keys_normalize_and_choose_matching_spelling() {
    let mut prefix_flat = score();
    prefix_flat
        .transpose(Transpose::Keys {
            from_key: "C".into(),
            to_key: "bE 大调".into(),
        })
        .unwrap();
    assert_eq!(prefix_flat.selected_key, "Eb");
    assert_eq!(prefix_flat.lines[0].chords[0].name, "Eb/G");
    assert_eq!(prefix_flat.lines[0].chords[1].name, "Cm7");

    let mut prefix_sharp = score();
    prefix_sharp
        .transpose(Transpose::Keys {
            from_key: "Am".into(),
            to_key: "#Fm".into(),
        })
        .unwrap();
    assert_eq!(prefix_sharp.selected_key, "F#m");
    assert_eq!(prefix_sharp.lines[0].chords[1].name, "F#m7");
}

#[test]
fn invalid_named_keys_leave_the_score_unchanged() {
    let mut score = score();
    let baseline: Value = serde_json::to_value(&score).unwrap();
    assert!(
        score
            .transpose(Transpose::Keys {
                from_key: "C".into(),
                to_key: "H".into()
            })
            .is_err()
    );
    assert_eq!(serde_json::to_value(&score).unwrap(), baseline);
}
#[test]
fn capo_recommendation_updates_lyric_chords_and_capo_together() {
    let mut score: Score = decode_json(
        br#"{"SelectedKey":"C","Capo":"2",
        "Lines":[{"Text":"word","Chords":[{"Name":"C","Position":0}]}]}"#,
    )
    .unwrap();
    score.apply_capo_recommendation("D".into(), 0).unwrap();
    assert_eq!(score.selected_key, "D");
    assert_eq!(score.lines[0].chords[0].name, "D");
    assert_eq!(serde_json::to_value(&score).unwrap()["Capo"], "");
    assert!(score.apply_capo_recommendation("G".into(), 13).is_err());
    assert_eq!(score.selected_key, "D");
}
