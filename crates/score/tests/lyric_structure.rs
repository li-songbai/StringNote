use stringnote_score::{LyricStructureEdit, Score, decode_json};

#[test]
fn swaps_adjacent_parts_and_keeps_interludes_attached() {
    let mut score: Score = decode_json(br#"{
        "Lines":[{"Text":"one","Chords":[{"Name":"C"}]}, {"Text":"two"},
                 {"Text":"three","PartTitle":"Chorus"}, {"Text":"four","PartTitle":"Outro"}],
        "TabSections":[{"Kind":1,"InsertAfterLineIndex":1}, {"Kind":"Interlude","InsertAfterLineIndex":2},
                       {"Kind":"Interlude","InsertAfterLineIndex":3}]
    }"#).unwrap();
    assert!(
        score
            .edit_lyric_structure(LyricStructureEdit::SwapParts { left_start: 1 })
            .is_err()
    );
    score
        .edit_lyric_structure(LyricStructureEdit::SwapParts { left_start: 0 })
        .unwrap();
    assert_eq!(
        score
            .lines
            .iter()
            .map(|line| line.text.as_str())
            .collect::<Vec<_>>(),
        ["three", "one", "two", "four"]
    );
    assert_eq!(score.lines[1].chords[0].name, "C");
    let json = serde_json::to_value(&score).unwrap();
    assert_eq!(json["Lines"][1]["PartTitle"], "段落 1");
    assert_eq!(json["TabSections"][0]["InsertAfterLineIndex"], 2);
    assert_eq!(json["TabSections"][1]["InsertAfterLineIndex"], 0);
    assert_eq!(json["TabSections"][2]["InsertAfterLineIndex"], 3);
}

#[test]
fn edits_stacked_lyrics_without_losing_chord_positions_or_blank_verses() {
    let mut score: Score =
        decode_json(br#"{"Lines":[{"Text":"abc","Chords":[{"Name":"C","Position":2}]}]}"#).unwrap();
    let line = &mut score.lines[0];
    assert!(line.edit_stacked_text("", "second").is_err());
    line.edit_stacked_text("xabc", "second\r\n\r\n fourth\n ")
        .unwrap();
    assert_eq!(line.alt_lyrics, ["second", "", " fourth"]);
    assert_eq!(line.chords[0].position, 3);
    line.edit_stacked_text("xabc", "").unwrap();
    assert!(line.alt_lyrics.is_empty());
}

#[test]
fn structural_edits_keep_legacy_tab_anchors_and_section_heading() {
    let mut score: Score = decode_json(br#"{
        "Lines": [{"Text":"one"}, {"Text":"two","PartTitle":"Chorus","RepeatCount":2}, {"Text":"three"}],
        "TabSections": [{"Kind":"Interlude","InsertAfterLineIndex":1}, {"Kind":1,"InsertAfterLineIndex":2},
                        {"Kind":"Intro","InsertAfterLineIndex":-1}]
    }"#).unwrap();
    score
        .edit_lyric_structure(LyricStructureEdit::Insert { index: 1 })
        .unwrap();
    score
        .edit_lyric_structure(LyricStructureEdit::Remove { index: 2 })
        .unwrap();
    let data = serde_json::to_value(&score).unwrap();
    assert_eq!(data["Lines"][2]["PartTitle"], "Chorus");
    assert_eq!(data["Lines"][2]["RepeatCount"], 2);
    assert_eq!(data["TabSections"][0]["InsertAfterLineIndex"], 1);
    assert_eq!(data["TabSections"][1]["InsertAfterLineIndex"], 2);
    assert_eq!(data["TabSections"][2]["InsertAfterLineIndex"], -1);
    score
        .edit_lyric_structure(LyricStructureEdit::SetPartTitle {
            index: 2,
            title: " ".into(),
        })
        .unwrap();
    assert!(serde_json::to_value(&score).unwrap()["Lines"][2]["PartTitle"].is_null());
    for _ in 0..3 {
        score
            .edit_lyric_structure(LyricStructureEdit::Remove { index: 0 })
            .unwrap();
    }
    assert_eq!(
        serde_json::to_value(&score).unwrap()["TabSections"][1]["InsertAfterLineIndex"],
        -1
    );
    score
        .edit_lyric_structure(LyricStructureEdit::Insert { index: 0 })
        .unwrap();
    assert_eq!(score.lines.len(), 1);
}
