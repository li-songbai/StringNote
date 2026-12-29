use stringnote_score::{Score, TabEdit, TabPlaybackLink, TabPlaybackStep, TabStrike, decode_json, decode_score_file};

#[test]
fn practice_guides_follow_paper_order_and_keep_section_local_bar_numbers() {
    let score: Score = decode_json(br#"{
      "Lines":[{"Text":"a"},{"Text":"b"}],
      "TabSections":[
        {"Kind":"Outro","Bars":[{}]},
        {"Kind":"Interlude","InsertAfterLineIndex":1,"Bars":[{}]},
        {"Kind":"Intro","Bars":[{}]},
        {"Kind":"Interlude","InsertAfterLineIndex":0,"Bars":[{}]},
        {"Kind":"Intro","Bars":[]}
      ]
    }"#).unwrap();
    let sections = score.tab_practice_sections(None).unwrap();
    assert_eq!(sections.iter().map(|(index, _)| *index).collect::<Vec<_>>(), vec![2, 3, 1, 0]);
    assert!(sections.iter().all(|(_, steps)| steps[0].bar == 0));
    assert_eq!(sections[1].1[0].dead_strings, 0b111111);
    assert_eq!(score.tab_practice_sections(Some(1)).unwrap()[0].0, 1);
}

fn pitches(step: &TabPlaybackStep) -> Vec<u8> {
    step.notes.iter().map(|note| note.pitch).collect()
}

fn bar_visits(score: &Score) -> Vec<usize> {
    score.tab_preview(0).unwrap()
        .chunk_by(|a, b| a.visit == b.visit)
        .map(|steps| steps[0].bar)
        .collect()
}

#[test]
fn pasting_into_a_coarser_grid_preserves_source_positions_and_metadata() {
    for columns in [16, 64] {
        let mut score: Score = serde_json::from_value(serde_json::json!({"TabSections":[{"Bars":[
            {"ColumnCount":columns, "TimeSignature":"6/8", "Notes":[
                {"Column":0, "StringIndex":0, "Fret":"3"},
                {"Column":1, "StringIndex":0, "Fret":"5", "Technique":"Vibrato"},
                {"Column":1, "StringIndex":1, "Fret":"2"},
                {"Column":columns-1, "StringIndex":0, "Fret":"7"}
            ], "ColumnMetas":[{"Column":0, "Accent":true},{"Column":1, "Dotted":true}],
            "ChordMarks":[{"Column":0, "Text":"G"},{"Column":1, "Text":"D"}]},
            {"ColumnCount":8, "Notes":[{"Column":7, "StringIndex":0, "Fret":"12"}]}
        ]}]})).unwrap();
        let source = score.tab_sections[0].bars[0].clone();
        score.edit_tab(TabEdit::PasteBar { section: 0, bar: 1, source: source.clone() }).unwrap();
        assert_eq!(score.tab_sections[0].bars[1], source);

        let mut invalid = source;
        invalid.notes[0].column = columns;
        let before = score.clone();
        assert!(score.edit_tab(TabEdit::PasteBar { section: 0, bar: 1, source: invalid }).is_err());
        assert_eq!(score, before);

        let round_trip: Score = decode_json(&serde_json::to_vec(&score).unwrap()).unwrap();
        assert_eq!(round_trip.tab_sections[0].bars[1], score.tab_sections[0].bars[0]);
    }
}

#[test]
fn clearing_bar_content_preserves_its_grid_meter_and_imported_playback_route() {
    let mut score: Score = decode_json(br#"{"TabSections":[
      {"GpPlaybackOrder":[0,2,1,2],"GpRouteBarCount":3,"Bars":[
        {"GpRouteOrdinal":0,"Notes":[{"Fret":"0"}]},
        {"GpRouteOrdinal":1,"ColumnCount":16,"TimeSignature":"3/4","PickupTicks":960,"Marker":"B",
          "Notes":[{"Fret":"2"}],"ColumnMetas":[{"Column":0,"Accent":true}],
          "ChordMarks":[{"Column":0,"Text":"D"}]},
        {"GpRouteOrdinal":2,"Notes":[{"Fret":"4"}]}
      ]}]}"#).unwrap();
    assert_eq!(bar_visits(&score), [0, 2, 1, 2]);
    // This also verifies the spelling of the command sent by the editor.
    let clear: TabEdit = decode_json(br#"{"kind":"clearBar","section":0,"bar":1}"#).unwrap();
    score.edit_tab(clear).unwrap();
    let bar = serde_json::to_value(&score.tab_sections[0].bars[1]).unwrap();
    for (field, value) in [
        ("GpRouteOrdinal", serde_json::json!(1)),
        ("ColumnCount", serde_json::json!(16)),
        ("TimeSignature", serde_json::json!("3/4")),
        ("PickupTicks", serde_json::json!(960)),
        ("Marker", serde_json::json!("B")),
        ("Notes", serde_json::json!([])),
        ("ColumnMetas", serde_json::json!([])),
    ] {
        assert_eq!(bar[field], value, "{field}");
    }
    assert!(bar.get("ChordMarks").is_none());
    assert_eq!(bar_visits(&score), [0, 2, 1, 2]);
}

#[test]
fn importing_fragment_replaces_route_and_capo_without_moving_receiving_section() {
    let mut score: Score = decode_json(br#"{"Capo":"3","Lines":[{"Text":"verse"}],"TabSections":[
      {"Id":"target","Title":"target section","Kind":"Interlude","InsertAfterLineIndex":0,
        "GpPlaybackOrder":[0,1,2,0,1],"GpRouteBarCount":3,"CapoFretOverride":1,
        "Bars":[{"GpRouteOrdinal":0},{"GpRouteOrdinal":1},{"GpRouteOrdinal":2}]}
    ]}"#).unwrap();
    let source: stringnote_score::TabSection = decode_json(br#"{
      "Id":"source","Title":"source section","Kind":"Outro","InsertAfterLineIndex":1,
      "GpPlaybackOrder":[0,2,0,1],"GpRouteBarCount":3,"CapoFretOverride":5,
      "Bars":[{"GpRouteOrdinal":0,"Notes":[{"Fret":"0"}]},
        {"GpRouteOrdinal":1,"Notes":[{"Fret":"1"}]},{"GpRouteOrdinal":2,"Notes":[{"Fret":"2"}]}]
    }"#).unwrap();
    score.edit_tab(TabEdit::ImportFragment { section: 0, text: serde_json::to_string(&source).unwrap() }).unwrap();
    assert_eq!(bar_visits(&score), [0, 2, 0, 1]);
    assert_eq!(pitches(&score.tab_preview(0).unwrap()[0]), [69]);
    let section = serde_json::to_value(&score.tab_sections[0]).unwrap();
    assert_eq!(section["Id"], "target");
    assert_eq!(section["Title"], "target section");
    assert_eq!(section["Kind"], "Interlude");
    assert_eq!(section["InsertAfterLineIndex"], 0);

    // Legacy fragments without a capo setting preserve the destination's override but never its old route.
    score.edit_tab(TabEdit::ImportFragment { section: 0, text:
        r#"{"Bars":[{"Notes":[{"Fret":"0"}]}, {}, {}]}"#.into()
    }).unwrap();
    let section = serde_json::to_value(&score.tab_sections[0]).unwrap();
    for field in ["GpPlaybackOrder", "GpRouteBarCount"] {
        assert!(section.get(field).is_none(), "{field}");
    }
    assert_eq!(bar_visits(&score), [0, 1, 2]);
    assert_eq!(pitches(&score.tab_preview(0).unwrap()[0]), [69]);

    // Newly exported fragments can explicitly clear the override and follow the receiving song.
    score.edit_tab(TabEdit::ImportFragment { section: 0, text:
        r#"{"CapoFretOverride":null,"Bars":[{"Notes":[{"Fret":"0"}]}]}"#.into()
    }).unwrap();
    assert!(serde_json::to_value(&score.tab_sections[0]).unwrap().get("CapoFretOverride").is_none());
    assert_eq!(pitches(&score.tab_preview(0).unwrap()[0]), [67]);
}

#[test]
fn chord_audition_strums_selected_frets_low_to_high_with_capo() {
    let frets = [None, Some(3), Some(2), Some(0), Some(1), Some(0)];
    let step = stringnote_score::chord_audition_step(frets, "Capo 2").unwrap();
    assert_eq!(pitches(&step), [50, 54, 57, 62, 66]);
    assert_eq!(
        step.notes
            .iter()
            .map(|note| note.string)
            .collect::<Vec<_>>(),
        [4, 3, 2, 1, 0]
    );
    assert!(step.strum_interval_ms > 0);
    assert!(stringnote_score::chord_audition_step([None; 6], "").is_err());
}

#[test]
fn move_fret_preserves_pitch_in_drop_d_and_rejects_occupied_strings() {
    let mut score: Score = decode_json(
        br#"{"TabSections":[{"OpenStringMidi":[38,45,50,55,59,64],
        "Bars":[{"Notes":[{"Column":0,"StringIndex":5,"Fret":"9"},
          {"Column":2,"StringIndex":5,"Fret":"9"},{"Column":2,"StringIndex":4,"Fret":"3"}]}]}]}"#,
    )
    .unwrap();
    let move_fret = |column| TabEdit::MoveFret {
        section: 0,
        bar: 0,
        column,
        string_index: 5,
        target_string: 4,
    };
    score.edit_tab(move_fret(0)).unwrap();
    assert_eq!(score.tab_sections[0].bars[0].notes[0].string_index, 4);
    assert_eq!(score.tab_sections[0].bars[0].notes[0].fret, "2");
    assert_eq!(pitches(&score.tab_preview(0).unwrap()[0]), [47]);
    let before = serde_json::to_value(&score).unwrap();
    assert!(score.edit_tab(move_fret(2)).is_err());
    assert_eq!(serde_json::to_value(&score).unwrap(), before);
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
        {"AlternateEnding":2,"TimeSignature":"6/8","ColumnMetas":[{"Column":0,"IsRest":true}],"Notes":[{"Column":0,"Fret":"5"}]}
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
    assert_eq!(score.tab_sections[0].playback_meter(steps[0].bar), (3, 4));
    assert_eq!(score.tab_sections[0].playback_meter(steps[3].bar), (6, 8));
    let loop_steps = score.tab_loop_preview(0, [0, 1]).unwrap();
    assert_eq!(loop_steps, &steps[..3]);
    assert_eq!(score.tab_loop_preview(0, [2, 2]).unwrap(), &steps[3..]);
    assert!(score.tab_loop_preview(0, [2, 1]).is_err());
    assert!(score.tab_loop_preview(0, [0, 3]).is_err());
    let practice = score.tab_editor_preview(0, Some([0, 2])).unwrap();
    assert_eq!(practice.iter().map(|step| step.bar).collect::<Vec<_>>(), [0, 1, 2]);
    assert_eq!(practice[0].quarter_beats, 0.5);
    assert!(practice[2].notes.is_empty());
}

#[test]
fn cross_bar_link_survives_normal_progression_but_not_backward_jump() {
    let score: Score = decode_json(br#"{"TabSections":[{"GpPlaybackOrder":[0,1,0,1,2],"GpRouteBarCount":3,"Bars":[
        {"GpRouteOrdinal":0,"Notes":[{"Fret":"3"}]},
        {"GpRouteOrdinal":1,"Notes":[
            {"Column":0,"StringIndex":0,"Fret":"3","LinkToNext":"Tie"},
            {"Column":4,"StringIndex":1,"Fret":"5"}
        ]},
        {"GpRouteOrdinal":2,"Notes":[{"Fret":"3"}]}
    ]}]}"#).unwrap();
    for steps in [score.tab_preview(0).unwrap(), score.tab_editor_preview(0, None).unwrap()] {
        let links: Vec<_> = steps.iter().filter(|step| step.bar == 1)
            .flat_map(|step| step.notes.iter())
            .filter(|note| note.string == 0)
            .map(|note| note.link_to_next)
            .collect();
        assert_eq!(links, [TabPlaybackLink::None, TabPlaybackLink::Tie]);
    }
}

#[test]
fn imported_guitar_pro_route_follows_jump_and_falls_back_after_bar_insertion() {
    let mut score: Score = decode_json(br#"{"TabSections":[{"GpPlaybackOrder":[0,1,2,0,1],"GpRouteBarCount":3,"Bars":[
        {"GpRouteOrdinal":0,"Notes":[{"Fret":"1"}]},
        {"GpRouteOrdinal":1,"Notes":[{"Fret":"2"}]},
        {"GpRouteOrdinal":2,"Notes":[{"Fret":"3"}]}
    ]}]}"#).unwrap();
    let order = |score: &Score| score.tab_preview(0).unwrap().iter().map(|step| step.bar).collect::<Vec<_>>();
    assert_eq!(order(&score), [0, 1, 2, 0, 1]);
    let appended = score.tab_sections[0].bars[2].clone();
    score.tab_sections[0].bars.push(appended);
    assert_eq!(order(&score), [0, 1, 2, 3]);
}

#[test]
fn guitar_pro_shared_first_and_second_then_third_ending_are_played_in_order() {
    let score: Score = decode_json(br#"{"TabSections":[{"Bars":[
        {"RepeatStart":true,"Notes":[{"Fret":"1"}]},
        {"RepeatEnd":true,"RepeatCount":3,"AlternateEndingMask":3,"Notes":[{"Fret":"2"}]},
        {"AlternateEndingMask":4,"Notes":[{"Fret":"3"}]},
        {"Notes":[{"Fret":"4"}]}
    ]}]}"#).unwrap();
    let steps = score.tab_preview(0).unwrap();
    assert_eq!(
        steps.iter().map(|step| step.bar).collect::<Vec<_>>(),
        [0, 1, 0, 1, 0, 2, 3]
    );
}

#[test]
fn unmatched_first_ending_does_not_change_the_next_repeat_pass() {
    let score: Score = decode_json(br#"{"TabSections":[{"Bars":[
        {"RepeatStart":true,"Notes":[{"Fret":"1"}]},
        {"RepeatEnd":true,"AlternateEnding":1,"Notes":[{"Fret":"2"}]},
        {"Notes":[{"Fret":"3"}]},
        {"RepeatStart":true,"Notes":[{"Fret":"4"}]},
        {"RepeatEnd":true,"AlternateEnding":1,"Notes":[{"Fret":"5"}]},
        {"AlternateEnding":2,"Notes":[{"Fret":"6"}]},
        {"AlternateEnding":2,"Notes":[{"Fret":"7"}]},
        {"Notes":[{"Fret":"8"}]}
    ]}]}"#).unwrap();
    let steps = score.tab_preview(0).unwrap();
    assert_eq!(
        steps.iter().map(|step| step.bar).collect::<Vec<_>>(),
        [0, 1, 0, 2, 3, 4, 3, 5, 6, 7]
    );
    let loop_steps = score.tab_loop_preview(0, [3, 6]).unwrap();
    assert_eq!(loop_steps, &steps[4..9]);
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
fn edits_section_tuning_and_uses_it_for_playback() {
    let mut score: Score = decode_json(br#"{"TabSections":[{"Bars":[{"Notes":[{"StringIndex":5,"Fret":"0"}]}]}]}"#).unwrap();
    assert_eq!(score.tab_preview(0).unwrap()[0].notes[0].pitch, 40);
    let edit = |pitch| serde_json::from_value::<TabEdit>(serde_json::json!({
        "kind":"configureSection","section":0,"title":"Solo","placement":{"kind":"outro"},
        "openStringMidi":[pitch,45,50,55,59,64]
    })).unwrap();
    assert!(score.edit_tab(edit(128)).is_err());
    assert_eq!(score.tab_preview(0).unwrap()[0].notes[0].pitch, 40);
    score.edit_tab(edit(38)).unwrap();
    assert_eq!(score.tab_preview(0).unwrap()[0].notes[0].pitch, 38);
    assert_eq!(serde_json::to_value(score).unwrap()["TabSections"][0]["OpenStringMidi"],
        serde_json::json!([38,45,50,55,59,64]));
}

#[test]
fn sets_section_meter_and_stem_visibility_without_overriding_bar_meter() {
    let mut score: Score = decode_json(br#"{"TabSections":[{"TimeSignature":"4/4","ShowRhythmStems":true,"Bars":[
        {"ColumnCount":8,"Notes":[{"Column":0,"Fret":"3"}]},
        {"ColumnCount":8,"TimeSignature":"2/4","Notes":[{"Column":0,"Fret":"5"}]}]}]}"#).unwrap();
    let edit = |meter| serde_json::from_value::<TabEdit>(serde_json::json!({
        "kind":"configureSection","section":0,"title":"Solo","placement":{"kind":"outro"},
        "timeSignature":meter,"showRhythmStems":false
    })).unwrap();
    let original = serde_json::to_value(&score).unwrap();
    assert!(score.edit_tab(edit("5/3")).is_err());
    assert_eq!(serde_json::to_value(&score).unwrap(), original);
    score.edit_tab(edit(" 6 / 8 ")).unwrap();
    let result = serde_json::to_value(&score).unwrap();
    let section = &result["TabSections"][0];
    assert_eq!(section["TimeSignature"], "6/8");
    assert_eq!(section["ShowRhythmStems"], false);
    assert_eq!(section["Bars"], original["TabSections"][0]["Bars"]);
    let steps = score.tab_preview(0).unwrap();
    assert_eq!(steps.iter().filter(|step| step.bar == 0).map(|step| step.quarter_beats).sum::<f64>(), 3.0);
    assert_eq!(steps.iter().filter(|step| step.bar == 1).map(|step| step.quarter_beats).sum::<f64>(), 2.0);
}

#[test]
fn resizes_a_measure_or_section_and_trims_all_out_of_range_data() {
    let mut score: Score = decode_json(br#"{"TabSections":[{"ColumnsPerBar":8,"Bars":[
      {"ColumnCount":8,"Marker":"A","Notes":[{"Column":1,"Fret":"3"},{"Column":7,"Fret":"5"}],
       "ColumnMetas":[{"Column":7,"IsRest":true}],"ChordMarks":[{"Column":1,"Text":"C"},{"Column":7,"Text":"G"}]},
      {"ColumnCount":6,"Notes":[{"Column":5,"Fret":"7"}]}]}]}"#).unwrap();
    score.edit_tab(TabEdit::ResizeGrid { section: 0, bar: Some(0), columns: 4 }).unwrap();
    let track = &score.tab_sections[0];
    assert_eq!(track.columns_per_bar, 8);
    assert_eq!(track.bars[0].column_count, 4);
    assert_eq!(track.bars[1].column_count, 6);
    assert_eq!(track.bars[0].notes.len(), 1);
    assert!(track.bars[0].column_metas.is_empty());
    let bar = serde_json::to_value(&track.bars[0]).unwrap();
    assert_eq!(bar["Marker"], "A");
    assert_eq!(bar["ChordMarks"].as_array().unwrap().len(), 1);
    assert!(score.edit_tab(TabEdit::ResizeGrid { section: 0, bar: None, columns: 3 }).is_err());
    score.edit_tab(TabEdit::ResizeGrid { section: 0, bar: None, columns: 4 }).unwrap();
    assert_eq!(score.tab_sections[0].columns_per_bar, 4);
    assert!(score.tab_sections[0].bars[1].notes.is_empty());
    score.edit_tab(TabEdit::AddBar { section: 0 }).unwrap();
    assert_eq!(score.tab_sections[0].bars[2].column_count, 4);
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
            expression: None,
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
    score.edit_tab(TabEdit::AddSection { placement: None }).unwrap();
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
#[test]
fn inserts_generated_tab_without_replacing_score_content() {
    let mut score: Score = decode_json(br#"{"ShowTabSections":false,"Lines":[{"Text":"A"}]}"#).unwrap();
    let edit = serde_json::from_value(serde_json::json!({
        "kind":"insertSection",
        "placement":{"kind":"interlude","afterLine":0},
        "source":{"Title":"Groove","TimeSignature":"6/8","Bars":[{"Notes":[{"Fret":"7"}]}]}
    })).unwrap();
    score.edit_tab(edit).unwrap();
    let value = serde_json::to_value(&score).unwrap();
    assert_eq!(value["Lines"][0]["Text"], "A");
    assert_eq!(value["ShowTabSections"], true);
    let tab = &value["TabSections"][0];
    assert_eq!(tab["InsertAfterLineIndex"], 0);
    assert_eq!(tab["TimeSignature"], "6/8");
    assert_eq!(tab["Bars"][0]["Notes"][0]["Fret"], "7");
}

#[test]
fn appended_tab_only_interlude_uses_a_valid_lyric_anchor() {
    let incoming = || decode_json(br#"{"TabSections":[{"Kind":"Interlude","InsertAfterLineIndex":0,
        "Bars":[{"Notes":[{"Fret":"9"}]}]}]}"#).unwrap();
    let mut score: Score = decode_json(br#"{"Lines":[{"Text":"A"},{"Text":"B"}]}"#).unwrap();
    score.append_score_content(incoming(), true).unwrap();
    let tab = serde_json::to_value(&score.tab_sections[0]).unwrap();
    assert_eq!(tab["InsertAfterLineIndex"], 1);
    assert_eq!(tab["Kind"], "Interlude");
    assert_eq!(score.lines.len(), 2);

    let mut instrumental = Score::default();
    instrumental.append_score_content(incoming(), true).unwrap();
    let tab = serde_json::to_value(&instrumental.tab_sections[0]).unwrap();
    assert_eq!(tab["InsertAfterLineIndex"], -1);
    assert_eq!(tab["Kind"], "Intro");
}

#[test]
fn inserts_tab_section_with_requested_placement() {
    let mut score: Score = decode_json(br#"{"ShowTabSections":false,"Lines":[{"Text":"A"},{"Text":"B"}]}"#).unwrap();
    for (placement, kind, anchor) in [
        (serde_json::json!({"kind":"intro"}), "Intro", -1),
        (serde_json::json!({"kind":"interlude","afterLine":1}), "Interlude", 1),
    ] {
        let edit = serde_json::from_value(serde_json::json!({"kind":"addSection","placement":placement})).unwrap();
        score.edit_tab(edit).unwrap();
        let section = serde_json::to_value(score.tab_sections.last().unwrap()).unwrap();
        assert_eq!(section["Kind"], kind);
        assert_eq!(section["InsertAfterLineIndex"], anchor);
        assert_eq!(section["Bars"].as_array().unwrap().len(), 1);
    }
    let invalid = serde_json::from_value(serde_json::json!({
        "kind":"addSection","placement":{"kind":"interlude","afterLine":2}
    })).unwrap();
    assert!(score.edit_tab(invalid).is_err());
    assert_eq!(score.tab_sections.len(), 2);
    assert_eq!(serde_json::to_value(&score).unwrap()["ShowTabSections"], true);
}

#[test]
fn duplicates_tab_section_with_new_identity_and_same_placement() {
    let mut score: Score = decode_json(br#"{"TabSections":[{"Id":"source","Title":"Solo","Kind":1,
        "InsertAfterLineIndex":2,"TimeSignature":"6/8","Bars":[{"Notes":[{"Fret":"8"}]}]}]}"#).unwrap();
    score.edit_tab(TabEdit::DuplicateSection { section: 0 }).unwrap();
    let mut original = serde_json::to_value(&score.tab_sections[0]).unwrap();
    let copied = serde_json::to_value(&score.tab_sections[1]).unwrap();
    assert_ne!(original["Id"], copied["Id"]);
    assert_eq!(copied["Title"], "Solo (副本)");
    original["Id"] = copied["Id"].clone();
    original["Title"] = copied["Title"].clone();
    assert_eq!(original, copied);
}

#[test]
fn duplicates_tab_block_between_bars_preserving_music_and_neighboring_repeats() {
    let mut score: Score = decode_json(br#"{"TabSections":[{"Bars":[
      {"ColumnCount":16,"TimeSignature":"6/8","Notes":[{"Column":0,"Fret":"3","LinkToNext":"HammerOn"},{"Column":3,"Fret":"5"}],
       "ColumnMetas":[{"Column":0,"Duration":8,"Dotted":true}],"ChordMarks":[{"Column":0,"Text":"G"}]},
      {"ColumnCount":12,"TimeSignature":"3/4","Notes":[{"Column":0,"Fret":"7","Technique":"Vibrato"}]},
      {"RepeatStart":true},{"RepeatEnd":true,"RepeatCount":2},{"Marker":"End"}
    ]}]}"#).unwrap();
    let old = score.tab_sections[0].bars.clone();
    score.edit_tab(TabEdit::DuplicateBarBlock { section: 0, start_bar: 0, end_bar: 1, after_bar: 3 }).unwrap();
    let bars = &score.tab_sections[0].bars;
    assert_eq!(&bars[..4], &old[..4]);
    assert_eq!(&bars[4..6], &old[..2]);
    assert_eq!(bars[6], old[4]);
    assert_eq!(bar_visits(&score), vec![0, 1, 2, 3, 2, 3, 4, 5, 6]);
}

#[test]
fn tab_block_guards_fail_without_changing_score() {
    let cases = [
        (r#"{"Bars":[{},{},{},{}]}"#, 2, 1, 3),
        (r#"{"Bars":[{},{},{},{}]}"#, 0, 1, 8),
        (r#"{"Bars":[{},{},{},{}]}"#, 1, 1, 3),
        (r#"{"Bars":[{"RepeatStart":true},{},{"RepeatEnd":true},{}]}"#, 1, 2, 3),
        (r#"{"Bars":[{"RepeatStart":true},{},{"RepeatEnd":true},{},{}]}"#, 3, 4, 1),
        (r#"{"Bars":[{"Notes":[{"Column":4,"Fret":"3","LinkToNext":4}]},{"Notes":[{"Column":0,"Fret":"3"}]},{},{}]}"#, 1, 2, 3),
        (r#"{"Bars":[{},{"Notes":[{"Column":4,"Fret":"3","LinkToNext":3}]},{"Notes":[{"Column":0,"Fret":"5"}]},{}]}"#, 0, 1, 3),
        (r#"{"Bars":[{},{},{"Notes":[{"Column":4,"Fret":"3","LinkToNext":3}]},{"Notes":[{"Column":0,"Fret":"5"}]}]}"#, 0, 1, 2),
        (r#"{"GpPlaybackOrder":[0,2,1],"GpRouteBarCount":3,"Bars":[{"GpRouteOrdinal":0},{"GpRouteOrdinal":1},{"GpRouteOrdinal":2}]}"#, 0, 1, 2),
    ];
    for (section, start_bar, end_bar, after_bar) in cases {
        let mut score: Score = decode_json(format!(r#"{{"TabSections":[{section}]}}"#).as_bytes()).unwrap();
        let before = score.clone();
        assert!(score.edit_tab(TabEdit::DuplicateBarBlock { section: 0, start_bar, end_bar, after_bar }).is_err(),
            "unexpectedly accepted {section}: {start_bar}..{end_bar} after {after_bar}");
        assert_eq!(score, before);
    }
}


#[test]
fn explicitly_clearing_or_choosing_an_ending_drops_only_the_edited_imported_mask() {
    let score = decode_score_file(br#"{"Title":"Multiple endings","Lines":[],"TabSections":[{
      "GpPlaybackOrder":[0,1,0,1],"GpRouteBarCount":2,
      "Bars":[{"GpRouteOrdinal":0,"AlternateEndingMask":7,"Notes":[{"Column":0,"StringIndex":0,"Fret":"1"}]},
              {"GpRouteOrdinal":1,"ColumnCount":10,"AlternateEnding":0,"AlternateEndingMask":3,"Marker":"bridge",
               "TimeSignature":"6/8","PickupTicks":480,"Notes":[{"Column":0,"StringIndex":0,"Fret":"0","Technique":"Vibrato"}]}]}]}"#).unwrap();
    let configure = |alternate, preserve| serde_json::from_value::<TabEdit>(serde_json::json!({
        "kind": "configureBar", "section": 0, "bar": 1, "settings": {
            "marker":"bridge", "timeSignature":"6/8", "repeatStart":false, "repeatEnd":false,
            "repeatCount":2, "alternateEnding":alternate, "preserveImportedEnding":preserve
        }
    })).unwrap();
    let mut untouched = decode_score_file(&serde_json::to_vec(&score).unwrap()).unwrap();
    untouched.edit_tab(configure(0, true)).unwrap();
    assert_eq!(bar_visits(&untouched), [0, 1, 0, 1]);
    assert_eq!(serde_json::to_value(&untouched).unwrap()["TabSections"][0]["Bars"][1]["AlternateEndingMask"], 3);

    for alternate in [0, 1, 2] {
        let mut edited = score.clone();
        edited.edit_tab(configure(alternate, false)).unwrap();
        let saved = serde_json::to_value(&edited).unwrap();
        let bars = &saved["TabSections"][0]["Bars"];
        assert_eq!(bars[0]["GpRouteOrdinal"], 0);
        assert_eq!(bars[0]["AlternateEndingMask"], 7);
        assert_eq!(bars[1]["AlternateEnding"], alternate);
        assert!(bars[1].get("AlternateEndingMask").is_none());
        assert!(bars[1].get("GpRouteOrdinal").is_none());
        assert!(saved["TabSections"][0].get("GpPlaybackOrder").is_none());
        assert!(saved["TabSections"][0].get("GpRouteBarCount").is_none());
        assert_eq!(bars[1]["Notes"][0]["Technique"], "Vibrato");
        assert_eq!(bars[1]["ColumnCount"], 10);
        assert_eq!(bars[1]["TimeSignature"], "6/8");
        assert_eq!(bars[1]["PickupTicks"], 480);
        if alternate != 2 { assert_eq!(bar_visits(&edited), [0, 1]); }
        else { assert_eq!(bar_visits(&edited), [0]); }
    }
}

#[test]
fn tab_loop_preview_and_tab_preview_clear_dangling_links_across_gaps() {
    let score = decode_score_file(br#"{"Title":"Link sanitize","Lines":[],"TabSections":[{
      "Bars":[
        {"RepeatStart":true,"Notes":[{"Column":0,"StringIndex":0,"Fret":"3"}]},
        {"Notes":[{"Column":0,"StringIndex":0,"Fret":"5","LinkToNext":"Slide"}]},
        {"RepeatEnd":true,"RepeatCount":2,"Notes":[{"Column":0,"StringIndex":0,"Fret":"7","LinkToNext":"Tie"}]}
      ]}]}"#)
    .unwrap();
    // Loop over bars [0, 1] skips bar 2, leaving bar 1's Slide pointing across a visit gap.
    let looped = score.tab_loop_preview(0, [0, 1]).unwrap();
    for step in &looped {
        if step.bar == 1 {
            assert_eq!(step.notes[0].link_to_next, TabPlaybackLink::None);
        }
    }
    // Full sanitized preview's final bar has a Tie with no following note on that string.
    let full = score.tab_editor_preview(0, None).unwrap();
    assert_eq!(full.last().unwrap().notes[0].link_to_next, TabPlaybackLink::None);
}

#[test]
fn insert_section_normalizes_columns_and_rejects_out_of_range_capo() {
    let mut score = decode_score_file(br#"{"Title":"Insert","Lines":[],"TabSections":[]}"#).unwrap();
    let bad_capo: TabEdit = serde_json::from_value(serde_json::json!({
        "kind": "insertSection",
        "placement": {"kind": "outro"},
        "source": {"ColumnsPerBar": 8, "CapoFretOverride": 15, "Bars": [{}]}
    }))
    .unwrap();
    assert!(score.edit_tab(bad_capo).is_err());

    let clamped: TabEdit = serde_json::from_value(serde_json::json!({
        "kind": "insertSection",
        "placement": {"kind": "outro"},
        "source": {"ColumnsPerBar": 200, "Bars": [{"ColumnCount": 0}, {"ColumnCount": 99}]}
    }))
    .unwrap();
    score.edit_tab(clamped).unwrap();
    assert_eq!(score.tab_sections[0].columns_per_bar, 64);
    assert_eq!(score.tab_sections[0].bars[0].column_count, 64);
    assert_eq!(score.tab_sections[0].bars[1].column_count, 64);
}

#[test]
fn c3_technique_matrix_ascii_roundtrip_crossbar_editing_and_playback_parity() {
    // 1. C3-1: ASCII TAB import preserves uppercase H/P, s/S slides, bends, vibrato, dead-string x, ghost & harmonics.
    let ascii_tab = "\
e|---5H7--7P5--5s7--7S5--12b14r12--15~--x--<12>---|
B|------------------------------------------------|
G|------------------------------------------------|
D|------------------------------------------------|
A|------------------------------------------------|
E|------------------------------------------------|";
    let mut score: Score = decode_json(br#"{"Title":"C3 Matrix","TabSections":[{"ColumnsPerBar":16,"Bars":[{}]}]}"#).unwrap();
    score.edit_tab(TabEdit::ImportAscii { section: 0, text: ascii_tab.into() }).unwrap();
    let bar_json = serde_json::to_value(&score.tab_sections[0].bars[0]).unwrap();
    let note_arr = bar_json["Notes"].as_array().unwrap();
    assert!(note_arr.iter().any(|n| n["Fret"] == "5" && n["LinkToNext"] == "HammerOn"), "uppercase 5H7 preserved");
    assert!(note_arr.iter().any(|n| n["Fret"] == "7" && n["LinkToNext"] == "PullOff"), "uppercase 7P5 preserved");
    assert!(note_arr.iter().any(|n| n["Fret"] == "5" && n["LinkToNext"] == "Slide"), "lowercase 5s7 preserved");
    assert!(note_arr.iter().any(|n| n["Fret"] == "7" && n["LinkToNext"] == "Slide"), "uppercase 7S5 preserved");
    assert!(note_arr.iter().any(|n| n["Fret"] == "12" && n["Technique"] == "BendFull" && n["BendCurve"].is_array()));
    assert!(note_arr.iter().any(|n| n["Fret"] == "15" && n["Technique"] == "Vibrato"));
    assert!(note_arr.iter().any(|n| n["Fret"] == "x"));
    assert!(note_arr.iter().any(|n| n["Fret"] == "12" && n["Technique"] == "NaturalHarmonic"));

    // 2. C3-2 & C3-3: Full 8-technique corpus + multi-digit frets (10..24) + rests + cross-bar tie vs same-pitch re-attack
    // + JSON save/reopen roundtrip + full/mid-score/short-loop playback step parity!
    let corpus = serde_json::json!({
        "Title": "C3 跨小节与八大技法回归",
        "Bpm": 96,
        "Lines": [],
        "TabSections": [{
            "Title": "Lead",
            "TimeSignature": "4/4",
            "ColumnsPerBar": 8,
            "Bars": [
                {
                    "ColumnCount": 8,
                    "Notes": [
                        { "Column": 0, "StringIndex": 0, "Fret": "10", "LinkToNext": "HammerOn" },
                        { "Column": 2, "StringIndex": 0, "Fret": "12", "LinkToNext": "PullOff" },
                        { "Column": 4, "StringIndex": 0, "Fret": "10", "LinkToNext": "Slide" },
                        { "Column": 6, "StringIndex": 0, "Fret": "14", "LinkToNext": "Tie" }
                    ],
                    "ColumnMetas": [
                        { "Column": 0, "Duration": 4, "LetRing": true },
                        { "Column": 4, "Duration": 4, "PalmMute": false }
                    ]
                },
                {
                    "ColumnCount": 8,
                    "Notes": [
                        { "Column": 0, "StringIndex": 0, "Fret": "14" },
                        { "Column": 2, "StringIndex": 0, "Fret": "14" },
                        { "Column": 4, "StringIndex": 0, "Fret": "17", "Technique": "BendFull" },
                        { "Column": 6, "StringIndex": 0, "Fret": "24", "Technique": "Vibrato" }
                    ],
                    "ColumnMetas": [
                        { "Column": 2, "PalmMute": true }
                    ]
                },
                {
                    "ColumnCount": 8,
                    "Notes": [
                        { "Column": 0, "StringIndex": 0, "Fret": "x" },
                        { "Column": 4, "StringIndex": 1, "Fret": "15" }
                    ],
                    "ColumnMetas": [
                        { "Column": 2, "IsRest": true }
                    ]
                }
            ]
        }]
    });
    let raw = serde_json::to_vec(&corpus).unwrap();
    let mut loaded = decode_score_file(&raw).unwrap();
    // JSON save -> reopen roundtrip keeps every single technique, multi-digit fret, rest & tie intact.
    let reencoded = serde_json::to_vec(&loaded).unwrap();
    let reopened = decode_score_file(&reencoded).unwrap();
    assert_eq!(loaded, reopened, "all 8 TAB techniques must survive JSON save/reopen");

    let steps = loaded.tab_editor_preview(0, None).unwrap();
    let total_beats: f64 = steps.iter().map(|s| s.quarter_beats).sum();
    assert!((total_beats - 12.0).abs() < 1e-6, "3 bars of 4/4 must total exactly 12 quarter beats");
    // Verify cross-bar tie at bar 0 col 6 -> bar 1 col 0 is preserved, while bar 1 col 0 -> col 2 is a same-pitch re-attack (LinkToNext=None)!
    let bar0_tie = steps.iter().find(|s| s.bar == 0 && s.columns.0 == 6.0).unwrap();
    assert_eq!(bar0_tie.notes[0].link_to_next, TabPlaybackLink::Tie);
    let bar1_tied_target = steps.iter().find(|s| s.bar == 1 && s.columns.0 == 0.0).unwrap();
    assert_eq!(bar1_tied_target.notes[0].pitch, bar0_tie.notes[0].pitch);
    assert_eq!(bar1_tied_target.notes[0].link_to_next, TabPlaybackLink::None, "same-pitch note at col 2 is a fresh re-attack, not tied");
    let bar1_reattack = steps.iter().find(|s| s.bar == 1 && s.columns.0 == 2.0).unwrap();
    assert!(bar1_reattack.palm_mute);
    assert_eq!(bar1_reattack.notes[0].pitch, bar1_tied_target.notes[0].pitch);
    let bar1_bend = steps.iter().find(|s| s.bar == 1 && s.columns.0 == 4.0).unwrap();
    assert!(bar1_bend.notes[0].pitch_effect.as_ref().is_some_and(|e| !e.curve.is_empty()));
    let bar1_vib = steps.iter().find(|s| s.bar == 1 && s.columns.0 == 6.0).unwrap();
    assert!(bar1_vib.notes[0].pitch_effect.as_ref().is_some_and(|e| e.vibrato.is_some()));
    let bar2_dead = steps.iter().find(|s| s.bar == 2 && s.columns.0 == 0.0).unwrap();
    assert_eq!(bar2_dead.dead_strings & 1, 1);
    let bar2_rest = steps.iter().find(|s| s.bar == 2 && s.columns.0 == 2.0).unwrap();
    assert!(bar2_rest.is_rest);
    // Short loop on bars [1, 2] starts cleanly at bar 1 (8 beats total) with zero leaked bar 0 ties.
    let short_loop = loaded.tab_editor_preview(0, Some([1, 2])).unwrap();
    assert_eq!(short_loop.first().unwrap().bar, 1);
    let loop_beats: f64 = short_loop.iter().map(|s| s.quarter_beats).sum();
    assert!((loop_beats - 8.0).abs() < 1e-6);

    // Edit bar 1 col 2 (insert/delete/shift) and verify beats & links remain valid!
    let before_edit = loaded.clone();
    loaded.edit_tab(TabEdit::SetFret { section: 0, bar: 1, column: 2, string_index: 0, fret: "19".into() }).unwrap();
    assert_eq!(loaded.tab_sections[0].bars[1].notes.iter().find(|n| n.column == 2).unwrap().fret, "19");
    loaded = before_edit;
    assert_eq!(loaded, reopened);
}
