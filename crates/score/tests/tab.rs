use stringnote_score::{Score, TabEdit, TabPlaybackLink, TabPlaybackStep, TabStrike, decode_json};

fn pitches(step: &TabPlaybackStep) -> Vec<u8> {
    step.notes.iter().map(|note| note.pitch).collect()
}

#[test]
fn arrangement_source_transposes_chords_and_appended_intro_keeps_its_capo() {
    let mut score: Score = decode_json(br#"{"Title":"Test","SelectedKey":"G","OriginalKey":"B","Capo":"4",
        "Lines":[{"Text":"word","PartTitle":"Chorus","Chords":[{"Name":"G/B","Position":2},{"Name":"C","Position":0}]}]}"#)
        .unwrap();
    let source = serde_json::to_value(score.arrangement_source()).unwrap();
    assert_eq!(source["concertKey"], "B");
    assert_eq!(source["chords"], serde_json::json!(["E", "B/D#"]));
    let intro = decode_json(
        br#"{"TabSections":[{"Kind":"Intro","CapoFretOverride":0,
        "Bars":[{"Notes":[{"StringIndex":0,"Fret":"0"}]}]}]}"#,
    )
    .unwrap();
    score.append_score_content(intro, true).unwrap();
    assert_eq!(pitches(&score.tab_preview(0).unwrap()[0]), [64]);
    assert_eq!(
        serde_json::to_value(&score.tab_sections[0]).unwrap()["Kind"],
        "Intro"
    );
}

#[test]
fn tab_preview_preserves_bends_and_percussion_and_resolves_arrow_only_strums() {
    let score: Score = decode_json(br#"{"TabSections":[{"Bars":[
      {"ChordMarks":[{"Column":0,"Text":"C"}],"ColumnMetas":[{"Column":0,"Strum":"Down"},{"Column":2,"Strum":5},
        {"Column":6,"Strum":"Mute","IsRest":true}],"Notes":[{"Column":4,"StringIndex":1,"Fret":"x"}]},
      {"ColumnMetas":[{"Column":0,"Strum":"Up"}],"Notes":[
        {"Column":4,"StringIndex":0,"Fret":"7","Technique":"BendFullVibrato",
         "BendCurve":[{"Position":0,"Semitones":0},{"Position":0.5,"Semitones":1.5},{"Position":1,"Semitones":0}]}]}
    ]}]}"#).unwrap();
    let steps = score.tab_preview(0).unwrap();
    assert_eq!(pitches(&steps[0]), [48, 52, 55, 60, 64]);
    assert_eq!(steps[1].strike, TabStrike::Slap);
    assert_eq!(steps[2].strike, TabStrike::DeadString);
    assert_eq!(steps[2].dead_strings, 1 << 1);
    assert!(steps[3].is_rest);
    assert_eq!(steps[3].strike, TabStrike::None);
    assert_eq!(pitches(&steps[4]), [64, 60, 55, 52]);
    let effect = steps[5].notes[0].pitch_effect.as_ref().unwrap();
    assert_eq!(effect.curve, [(0.0, 0.0), (0.5, 1.5), (1.0, 0.0)]);
    assert!(effect.vibrato.is_some());
}

#[test]
fn tab_preview_preserves_legacy_strum_order_and_articulation() {
    let score: Score = decode_json(br#"{
      "TabSections":[{"Bars":[{
        "ColumnMetas":[{"Column":0,"Strum":1,"Accent":true,"PalmMute":true},
          {"Column":2,"Strum":"Up"},{"Column":4,"Strum":"Arpeggio"},{"Column":6,"Strum":1,"IsRest":true}],
        "Notes":[{"Column":0,"StringIndex":0,"Fret":"0","LinkToNext":"Tie"},{"Column":0,"StringIndex":5,"Fret":"0","LinkToNext":3},
          {"Column":2,"StringIndex":0,"Fret":"0"},{"Column":2,"StringIndex":5,"Fret":"2"},
          {"Column":4,"StringIndex":0,"Fret":"0"},{"Column":4,"StringIndex":5,"Fret":"0"},
          {"Column":6,"StringIndex":0,"Fret":"0"}]
      }]}]
    }"#).unwrap();
    let steps = score.tab_preview(0).unwrap();
    assert_eq!(steps.len(), 4);
    assert!(steps.iter().all(|step| step.quarter_beats == 1.0));
    assert_eq!(pitches(&steps[0]), [40, 64]);
    assert_eq!(steps[0].notes[0].string, 5);
    assert_eq!(steps[0].notes[0].link_to_next, TabPlaybackLink::Slide);
    assert_eq!(steps[0].notes[1].link_to_next, TabPlaybackLink::Tie);
    assert_eq!(steps[0].strum_interval_ms, 11);
    assert!(steps[0].accent && steps[0].palm_mute);
    assert_eq!(pitches(&steps[1]), [64, 42]);
    assert_eq!(steps[1].strum_interval_ms, 9);
    assert!(!steps[1].accent && !steps[1].palm_mute);
    assert_eq!(pitches(&steps[2]), [40, 64]);
    assert_eq!(steps[2].strum_interval_ms, 26);
    assert!(steps[3].notes.is_empty() && steps[3].is_rest);
}

#[test]
fn tab_preview_follows_volta_pickup_tuning_and_rest() {
    let score: Score = decode_json(br#"{
      "Capo":"2","TabSections":[{"OpenStringMidi":[38,45,50,55,59,64],"TimeSignature":"3/4","Bars":[
        {"RepeatStart":true,"PickupTicks":480,"Notes":[{"Column":0,"StringIndex":5,"Fret":"3"}]},
        {"RepeatEnd":true,"AlternateEnding":1,"Notes":[{"Column":0,"Fret":"7"}]},
        {"AlternateEnding":2,"ColumnMetas":[{"Column":0,"IsRest":true}],"Notes":[{"Column":0,"Fret":"5"}]}
      ]}]
    }"#).unwrap();
    let steps = score.tab_preview(0).unwrap();
    assert_eq!(
        steps.iter().map(|step| step.bar).collect::<Vec<_>>(),
        [0, 1, 0, 2]
    );
    assert_eq!(pitches(&steps[0]), [43]);
    assert_eq!(steps[0].quarter_beats, 0.5);
    assert_eq!(steps[1].quarter_beats, 3.0);
    assert!(steps[3].notes.is_empty());
}

#[test]
fn edits_meter_and_repeat_without_changing_existing_notes_or_pickup() {
    let mut score: Score =
        decode_json(br#"{"TabSections":[{"Bars":[{"PickupTicks":120,"Notes":[{"Fret":"3"}]}]}]}"#)
            .unwrap();
    let edit = |meter: &str| {
        serde_json::from_value(serde_json::json!({
        "kind":"configureBar", "section":0, "bar":0,
        "settings":{"marker":" B ","timeSignature":meter,"repeatStart":true,"repeatEnd":true,"repeatCount":3,"alternateEnding":2}
    })).unwrap()
    };
    assert!(score.edit_tab(edit("6/3")).is_err());
    score.edit_tab(edit(" 6 / 8 ")).unwrap();
    let bar = serde_json::to_value(&score.tab_sections[0].bars[0]).unwrap();
    assert_eq!(bar["TimeSignature"], "6/8");
    assert_eq!(bar["PickupTicks"], 120);
    assert_eq!(bar["RepeatStart"], true);
    assert_eq!(bar["RepeatEnd"], true);
    assert_eq!(bar["RepeatCount"], 3);
    assert_eq!(bar["AlternateEnding"], 2);
    assert_eq!(bar["Marker"], "B");
    assert_eq!(bar["Notes"][0]["Fret"], "3");
    score.edit_tab(edit("")).unwrap();
    assert!(
        serde_json::to_value(&score.tab_sections[0].bars[0]).unwrap()["TimeSignature"].is_null()
    );
}

#[test]
fn inserts_and_duplicates_tab_measures_without_losing_legacy_metadata() {
    let mut score: Score = decode_json(
        br#"{"TabSections":[{"ColumnsPerBar":12,"Bars":[
        {"Marker":"A","RepeatEnd":true,"Notes":[{"Fret":"5","Technique":"Vibrato"}],
        "ColumnMetas":[{"Duration":"Eighth","Dotted":true}]},{"Marker":"B"}]}]}"#,
    )
    .unwrap();
    score
        .edit_tab(TabEdit::DuplicateBar { section: 0, bar: 0 })
        .unwrap();
    score
        .edit_tab(TabEdit::InsertBar {
            section: 0,
            after_bar: 1,
        })
        .unwrap();
    let bars = &score.tab_sections[0].bars;
    assert_eq!(bars[0], bars[1]);
    assert_eq!(bars[2].column_count, 12);
    assert!(bars[2].notes.is_empty());
    assert_eq!(serde_json::to_value(&bars[3]).unwrap()["Marker"], "B");
    for _ in 0..3 {
        score
            .edit_tab(TabEdit::RemoveBar { section: 0, bar: 0 })
            .unwrap();
    }
    assert!(
        score
            .edit_tab(TabEdit::RemoveBar { section: 0, bar: 0 })
            .is_err()
    );
}

#[test]
fn sets_tab_articulation_without_modifying_other_note_fields() {
    let mut score: Score = decode_json(br#"{"TabSections":[{"Bars":[{"Notes":[
        {"Column":1,"StringIndex":2,"Fret":"7","GraceFret":"6","Technique":"NaturalHarmonic"}]}]}]}"#).unwrap();
    let edit =
        r#"{"kind":"setArticulation","section":0,"bar":0,"column":1,"stringIndex":2,"link":3}"#;
    score.edit_tab(serde_json::from_str(edit).unwrap()).unwrap();
    let note = serde_json::to_value(&score.tab_sections[0].bars[0].notes[0]).unwrap();
    assert_eq!(note["LinkToNext"], 3);
    assert_eq!(note["Technique"], "NaturalHarmonic");
    assert_eq!(note["GraceFret"], "6");
    assert_eq!(note["Fret"], "7");
    let invalid = edit.replace("\"link\":3", "\"link\":5");
    assert!(
        score
            .edit_tab(serde_json::from_str(&invalid).unwrap())
            .is_err()
    );
}

#[test]
fn setting_tab_rhythm_preserves_other_column_metadata() {
    let mut score: Score = decode_json(
        br#"{
      "TabSections":[{"Bars":[{"Notes":[{"Column":1,"Fret":"3"},{"Column":2,"Fret":"5"}],
        "ColumnMetas":[{"Column":1,"Duration":"Quarter","Strum":"Down"}]}]}]
    }"#,
    )
    .unwrap();
    score
        .edit_tab(TabEdit::SetRhythm {
            section: 0,
            bar: 0,
            column: 1,
            duration: 8,
            dotted: true,
            rest: true,
        })
        .unwrap();
    let bar = &score.tab_sections[0].bars[0];
    assert_eq!(bar.notes.len(), 1);
    assert_eq!(bar.notes[0].column, 2);
    let meta = serde_json::to_value(&bar.column_metas[0]).unwrap();
    assert_eq!(meta["Duration"], 8);
    assert_eq!(meta["Dotted"], true);
    assert_eq!(meta["IsRest"], true);
    assert_eq!(meta["Strum"], "Down");
}

#[test]
fn editing_one_fret_preserves_legacy_tab_data_and_clears_rest() {
    let input = br#"{
        "TabSections": [{
            "Kind": 1,
            "TimeSignature":"7/8",
            "OpenStringMidi":[38,45,50,55,59,64],
            "Bars":[{
                "ColumnCount":4,
                "PickupTicks":480,
                "RepeatEnd":true,
                "AlternateEnding":2,
                "Notes":[{
                    "Column":1,"StringIndex":0,"Fret":"5",
                    "LinkToNext":"Tie","Technique":"BendFull",
                    "BendCurve":[{"Position":0,"Semitones":0},{"Position":1,"Semitones":2}]
                }],
                "ColumnMetas":[{"Column":1,"Duration":64,"IsRest":true,"TupletGroup":3}],
                "ChordMarks":[{"Column":1,"Text":"Em"}]
            }]
        }]
    }"#;
    let mut score: Score = decode_json(input).unwrap();
    let edit = |fret: &str, string_index| TabEdit::SetFret {
        section: 0,
        bar: 0,
        column: 1,
        string_index,
        fret: fret.into(),
    };
    assert!(score.edit_tab(edit("7", 6)).is_err());
    assert!(score.edit_tab(edit("37", 0)).is_err());
    score.edit_tab(edit("7", 0)).unwrap();
    score.edit_tab(edit("X", 5)).unwrap();
    let output = serde_json::to_value(&score).unwrap();
    let section = &output["TabSections"][0];
    let bar = &section["Bars"][0];
    assert_eq!(section["Kind"], 1);
    assert_eq!(section["TimeSignature"], "7/8");
    assert_eq!(section["OpenStringMidi"][0], 38);
    assert_eq!(bar["PickupTicks"], 480);
    assert_eq!(bar["RepeatEnd"], true);
    assert_eq!(bar["AlternateEnding"], 2);
    assert_eq!(bar["ChordMarks"][0]["Text"], "Em");
    assert_eq!(bar["Notes"][0]["Fret"], "7");
    assert_eq!(bar["Notes"][0]["LinkToNext"], "Tie");
    assert_eq!(bar["Notes"][0]["BendCurve"][1]["Semitones"], 2);
    assert_eq!(bar["Notes"][1]["Fret"], "x");
    assert_eq!(bar["ColumnMetas"][0]["Duration"], 64);
    assert_eq!(bar["ColumnMetas"][0]["TupletGroup"], 3);
    assert_eq!(bar["ColumnMetas"][0]["IsRest"], false);
    score.edit_tab(edit("", 0)).unwrap();
    assert_eq!(score.tab_sections[0].bars[0].notes.len(), 1);
}

#[test]
fn creates_and_extends_a_tail_section_for_a_legacy_score_without_tab() {
    let mut score: Score =
        decode_json(br#"{"Lines":[{"Text":"A"}],"TabSections":null,"ShowTabSections":false}"#)
            .unwrap();
    score.edit_tab(TabEdit::AddSection).unwrap();
    score.edit_tab(TabEdit::AddBar { section: 0 }).unwrap();
    score
        .edit_tab(TabEdit::SetFret {
            section: 0,
            bar: 1,
            column: 7,
            string_index: 5,
            fret: "0".into(),
        })
        .unwrap();
    let output = serde_json::to_value(&score).unwrap();
    let section = &output["TabSections"][0];
    assert_eq!(output["ShowTabSections"], true);
    assert_eq!(section["Kind"], "Outro");
    assert_eq!(section["InsertAfterLineIndex"], 0);
    assert_eq!(section["Bars"][1]["Notes"][0]["Fret"], "0");
}
#[test]
fn configures_tab_placement_and_preserves_measures() {
    let mut score: stringnote_score::Score = stringnote_score::decode_json(
        br#"{"Lines":[{"Text":"verse"}],"TabSections":[{"Kind":2,"Bars":[{"Notes":[{"Fret":"7"}]}]}]}"#
    ).unwrap();
    let edit = |json: &str| serde_json::from_str::<stringnote_score::TabEdit>(json).unwrap();
    let invalid = edit(
        r#"{"kind":"configureSection","section":0,"title":"Solo","placement":{"kind":"interlude","afterLine":1}}"#,
    );
    assert!(score.edit_tab(invalid).is_err());
    let original_bars = serde_json::to_value(&score.tab_sections[0].bars).unwrap();
    for (placement, kind, anchor) in [
        (r#"{"kind":"intro"}"#, "Intro", -1),
        (r#"{"kind":"interlude","afterLine":0}"#, "Interlude", 0),
        (r#"{"kind":"outro"}"#, "Outro", 0),
    ] {
        let payload = format!(
            r#"{{"kind":"configureSection","section":0,"title":" Solo ","placement":{placement}}}"#
        );
        score.edit_tab(edit(&payload)).unwrap();
        let saved = serde_json::to_value(&score.tab_sections[0]).unwrap();
        assert_eq!(saved["Kind"], kind);
        assert_eq!(saved["Title"], "Solo");
        assert_eq!(saved["InsertAfterLineIndex"], anchor);
        assert_eq!(saved["Bars"], original_bars);
    }
    score
        .edit_tab(edit(r#"{"kind":"removeSection","section":0}"#))
        .unwrap();
    assert!(score.tab_sections.is_empty());
}
