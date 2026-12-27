use stringnote_score::decode_score_file;

#[test]
fn lyric_midi_interprets_extensions_inversions_capo_and_unknown_labels() {
    let mut input = serde_json::json!({
        "Title":"Harmony",
        "Lines":[{"Text":"test","Chords":[
            {"Name":"Cadd9"}, {"Name":"G/B"}, {"Name":"C9"}, {"Name":"Csus2"},
            {"Name":"Dsus4"}, {"Name":"G/A"}, {"Name":"Cmaj9"}, {"Name":"Cm9"},
            {"Name":"F#7b9"}, {"Name":"BbM7"}, {"Name":"C7#9"},
            {"Name":"Custom text"}, {"Name":"Gnot-a-chord"}, {"Name":"C"},
            {"Name":"Am"}, {"Name":"C/C"}, {"Name":"Bbø7"}, {"Name":"Dsus"},
            {"Name":"F#m11"}, {"Name":"#Fm7-4"}, {"Name":"E13"}, {"Name":"C6/9"}
        ]}]
    });
    let parse = |values: &serde_json::Value| decode_score_file(&serde_json::to_vec(values).unwrap()).unwrap();
    let pitches = parse(&input).lyric_midi_pitches();
    assert_eq!(pitches["Cadd9"], [48, 52, 55, 62]);
    assert_eq!(pitches["G/B"], [47, 55, 62]);
    assert_eq!(pitches["C9"], [48, 52, 55, 58, 62]);
    assert_eq!(pitches["Csus2"], [48, 50, 55]);
    assert_eq!(pitches["Dsus4"], [50, 55, 57]);
    assert_eq!(pitches["Dsus"], pitches["Dsus4"]);
    assert_eq!(pitches["F#m11"], [54, 57, 61, 64, 68, 71]);
    assert_eq!(pitches["#Fm7-4"], pitches["F#m11"]);
    assert_eq!(pitches["E13"], [52, 56, 59, 62, 66, 73]);
    assert_eq!(pitches["C6/9"], [48, 52, 55, 57, 62]);
    assert_eq!(pitches["G/A"], [45, 55, 59, 62]);
    assert_eq!(pitches["Cmaj9"], [48, 52, 55, 59, 62]);
    assert_eq!(pitches["Cm9"], [48, 51, 55, 58, 62]);
    assert_eq!(pitches["F#7b9"], [54, 58, 61, 64, 67]);
    assert_eq!(pitches["BbM7"], [58, 62, 65, 69]);
    assert_eq!(pitches["C7#9"], [48, 52, 55, 58, 63]);
    assert_eq!(pitches["Bbø7"], [58, 61, 64, 68]);
    assert_eq!(pitches["C"], [48, 52, 55]);
    assert_eq!(pitches["C/C"], pitches["C"]);
    assert_eq!(pitches["Am"], [57, 60, 64]);
    assert!(pitches["Custom text"].is_empty());
    assert!(pitches["Gnot-a-chord"].is_empty());

    input["Capo"] = "2 品".into();
    let capo = parse(&input).lyric_midi_pitches();
    assert_eq!(capo["Cadd9"], [50, 54, 57, 64]);
    assert_eq!(capo["G/B"], [49, 57, 64]);
}
