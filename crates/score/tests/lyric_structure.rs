use stringnote_score::{LyricStructureEdit, Score, align_alternate_lyric, decode_json};

#[test]
fn aligns_lyric_groups_using_half_width_cells_and_retains_unmatched_phrasing() {
    assert_eq!(align_alternate_lyric("春天    come", "夜 go"), "夜      go");
    assert_eq!(align_alternate_lyric("😀   sing", "A go"), "A    go");
    assert_eq!(align_alternate_lyric("a   b", "很长的一组 c"), "很长的一组 c");
    assert_eq!(align_alternate_lyric("a b", "  one   two  three"), "one   two  three");
    assert_eq!(align_alternate_lyric("a b", " "), "");

    let original = br#"{"Lines":[
        {"Text":"abcd    end","PartTitle":"first","Chords":[{"Name":"C","Position":1}]},
        {"Text":"a go","PartTitle":"second","AltLyrics":["x stay"]},
        {"Text":"o stop","PartTitle":"third"}]}"#;
    let mut pair: Score = decode_json(original).unwrap();
    pair.edit_lyric_structure(LyricStructureEdit::StackParts { target: 0, source: 1 }).unwrap();
    assert_eq!(pair.lines[0].alt_lyrics, ["a       go", "x       stay"]);
    assert_eq!(pair.lines[0].chords[0].position, 1);
    let mut batch: Score = decode_json(original).unwrap();
    batch.edit_lyric_structure(LyricStructureEdit::StackSelectedParts { starts: vec![2, 0, 1] }).unwrap();
    assert_eq!(batch.lines[0].alt_lyrics, ["a       go", "x       stay", "o       stop"]);
    assert_eq!(batch.lines[0].chords, pair.lines[0].chords);
}

#[test]
fn auto_segmentation_can_use_line_length_when_there_is_no_refrain() {
    let mut score = Score::import_lyrics(
        "春山草长\n江水入海\n秋云远去\n夜灯微亮\n晴雨相间\n归鸟穿林\n潮来潮落\n烟火人间".as_bytes(),
        "测试",
    )
    .unwrap();
    score
        .edit_lyric_structure(LyricStructureEdit::AutoSegment)
        .unwrap();
    let json = serde_json::to_value(score).unwrap();
    assert_eq!(json["Lines"][0]["PartTitle"], "段落 1");
    assert_eq!(json["Lines"][4]["PartTitle"], "段落 2");
}

#[test]
fn auto_segmentation_preserves_section_and_tab_boundaries() {
    let mut score: Score = decode_json(
        br#"{"Lines":[
        {"Text":"start","PartTitle":"Original","Chords":[{"Name":"C"}]},
        {"Text":"Repeat!","AltLyrics":["extra"]},{"Text":"the refrain"},
        {"Text":"bridge"},{"Text":"repeat"},{"Text":"the refrain"}],
        "TabSections":[{"Kind":"Interlude","InsertAfterLineIndex":2}]}"#,
    )
    .unwrap();
    score
        .edit_lyric_structure(LyricStructureEdit::AutoSegment)
        .unwrap();
    let value = serde_json::to_value(&score).unwrap();
    assert_eq!(value["Lines"][0]["PartTitle"], "Original");
    assert_eq!(value["Lines"][1]["PartTitle"], "副歌");
    assert_eq!(value["Lines"][1]["AltLyrics"], serde_json::json!(["extra"]));
    assert_eq!(value["Lines"][4]["PartTitle"], "副歌");
    assert_eq!(value["TabSections"][0]["InsertAfterLineIndex"], 2);
    score
        .edit_lyric_structure(LyricStructureEdit::AutoSegment)
        .unwrap();
    assert_eq!(serde_json::to_value(&score).unwrap(), value);
}

#[test]
fn stacks_compatible_parts_and_retains_the_existing_interlude_and_repeat() {
    let mut score: Score = decode_json(
        br#"{"Lines":[
        {"Text":"second verse","PartTitle":"B"},{"Text":"second line"},
        {"Text":"first verse","PartTitle":"A","Chords":[{"Name":"C"}]},{"Text":"first line"}],
        "TabSections":[{"Kind":"Interlude","InsertAfterLineIndex":3}]}"#,
    )
    .unwrap();
    score
        .edit_lyric_structure(LyricStructureEdit::SetPartRepeat { index: 2, count: 3 })
        .unwrap();
    score
        .edit_lyric_structure(LyricStructureEdit::StackParts {
            target: 2,
            source: 0,
        })
        .unwrap();
    assert_eq!(score.lines.len(), 2);
    assert_eq!(score.lines[0].alt_lyrics, ["second verse"]);
    assert_eq!(score.lines[0].chords[0].name, "C");
    let json = serde_json::to_value(score).unwrap();
    assert_eq!(json["Lines"][0]["RepeatCount"], 3);
    assert_eq!(json["TabSections"][0]["InsertAfterLineIndex"], 1);
}

#[test]
fn replaces_full_lyrics_preserving_retained_lines_and_tab_anchors() {
    let mut score: Score = decode_json(br#"{"Lines":[
        {"Text":"one","PartTitle":"Verse","AltLyrics":["later"],"Chords":[{"Name":"C","Position":1}]},
        {"Text":"two","Chords":[{"Name":"G"}]},
        {"Text":"three"}],
        "TabSections":[{"Kind":"Interlude","InsertAfterLineIndex":0},{"Kind":"Interlude","InsertAfterLineIndex":3}]}"#).unwrap();
    score
        .edit_lyric_structure(LyricStructureEdit::ReplaceAllLyrics {
            text: "--- New ---\n[00:04.25]two\none\nfour\nfive".into(),
        })
        .unwrap();
    assert_eq!(score.lines[0].chords[0].name, "G");
    assert_eq!(score.lines[1].chords[0].position, 1);
    assert_eq!(score.lines[1].alt_lyrics, ["later"]);
    assert_eq!(score.lines[3].text, "five");
    let json = serde_json::to_value(&score).unwrap();
    assert_eq!(json["Lines"][0]["PartTitle"], "New");
    assert_eq!(json["TabSections"][0]["InsertAfterLineIndex"], 1);
    assert_eq!(json["TabSections"][1]["InsertAfterLineIndex"], 4);
}

#[test]
fn compact_layout_merges_alt_lyrics_and_rebases_utf16_chords_and_interlude() {
    let mut score: Score = decode_json(
        r#"{"Lines":[
        {"Text":"夜😀 风","AltLyrics":["月😀 光"],"Chords":[{"Name":"C","Position":4}]},
        {"Text":"晴天","AltLyrics":["雨天"],"Chords":[{"Name":"G","Position":1}]},
        {"Text":"段落","PartTitle":"副歌"}],
        "TabSections":[{"Kind":"Interlude","InsertAfterLineIndex":1}]}"#
            .as_bytes(),
    )
    .unwrap();
    score.edit_lyric_structure(serde_json::from_value(serde_json::json!({
        "kind":"compactLayout",
        "rows":[{"text":"夜😀风","alternate":["月😀光"]},{"text":"晴天","alternate":["雨天"]},{"text":"段落","alternate":[]}],
        "joins":[{"index":0,"separator":" "}]
    })).unwrap()).unwrap();
    assert_eq!(score.lines[0].text, "夜😀风 晴天");
    assert_eq!(score.lines[0].alt_lyrics, ["月😀光 雨天"]);
    assert_eq!(
        score.lines[0]
            .chords
            .iter()
            .map(|chord| chord.position)
            .collect::<Vec<_>>(),
        [3, 6]
    );
    assert_eq!(
        serde_json::to_value(&score).unwrap()["TabSections"][0]["InsertAfterLineIndex"],
        0
    );
}

#[test]
fn arrangement_inserts_copies_and_references_then_moves_a_whole_part() {
    let mut score: Score = decode_json(
        br#"{"Lines":[
        {"Text":"one","PartTitle":"Verse","AltLyrics":["later"],"Chords":[{"Name":"C"}]},
        {"Text":"two"},{"Text":"three","PartTitle":"Chorus"}],
        "TabSections":[{"Kind":"Interlude","InsertAfterLineIndex":1}]}"#,
    )
    .unwrap();
    let mut apply = |edit| {
        score
            .edit_lyric_structure(serde_json::from_value(edit).unwrap())
            .unwrap();
        serde_json::to_value(&score).unwrap()
    };
    let copy = apply(serde_json::json!({"kind":"insertPart","index":1,"source":{
        "kind":"copy","start":0,"title":"Verse copy","includeChords":false
    }}));
    assert_eq!(copy["Lines"][1]["AltLyrics"], serde_json::json!(["later"]));
    assert_eq!(copy["Lines"][1]["Chords"], serde_json::json!([]));
    assert_eq!(copy["Lines"][3]["PartTitle"], "Verse（续）");
    assert_eq!(copy["TabSections"][0]["InsertAfterLineIndex"], 3);
    let reference = apply(
        serde_json::json!({"kind":"insertPart","index":4,"source":{"kind":"reference","start":0}}),
    );
    assert_eq!(reference["Lines"][4]["IsReferenceLine"], true);
    assert_eq!(reference["Lines"][4]["Text"], "→ 反复 [Verse]");
    let moved = apply(serde_json::json!({"kind":"swapParts","leftStart":3}));
    assert_eq!(moved["Lines"][3]["IsReferenceLine"], true);
    assert_eq!(moved["Lines"][4]["Text"], "two");
    assert_eq!(moved["TabSections"][0]["InsertAfterLineIndex"], 4);
    let new_part = apply(
        serde_json::json!({"kind":"insertPart","index":0,"source":{"kind":"new","title":"Intro","lyrics":"a\nb"}}),
    );
    assert_eq!(new_part["Lines"][0]["PartTitle"], "Intro");
    assert_eq!(new_part["Lines"][1]["Text"], "b");
    assert_eq!(new_part["TabSections"][0]["InsertAfterLineIndex"], 6);
}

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

#[test]
fn edit_text_never_lands_chord_position_inside_utf16_surrogate_pair() {
    let mut score: Score = decode_json(
        r#"{"Lines":[{"Text":"一二三","Chords":[{"Name":"C","Position":2}]}]}"#.as_bytes(),
    )
    .unwrap();
    score.lines[0].edit_text("😎");
    let pos = score.lines[0].chords[0].position;
    assert!(matches!(pos, 0 | 2), "mid-surrogate offset: {pos}");
    assert!(score.lines[0].move_chord(0, pos, false));

    let mut emoji: Score = decode_json(
        r#"{"Lines":[{"Text":"😀😁","Chords":[{"Name":"Am","Position":2}]}]}"#.as_bytes(),
    )
    .unwrap();
    emoji.lines[0].edit_text("😎");
    let emoji_pos = emoji.lines[0].chords[0].position;
    assert!(matches!(emoji_pos, 0 | 2), "mid-surrogate offset: {emoji_pos}");
    assert!(emoji.lines[0].move_chord(0, emoji_pos, false));
}

#[test]
fn remove_line_never_stamps_part_title_onto_reference_line_or_orphans_reference() {
    let mut score: Score = decode_json(
        r#"{
        "Lines": [
            {"Text":"主歌一句","PartTitle":"主歌","RepeatCount":1},
            {"Text":"桥段一句","PartTitle":"桥段","RepeatCount":2},
            {"Text":"→ 反复 [主歌]","IsReferenceLine":true}
        ]
    }"#
        .as_bytes(),
    )
    .unwrap();
    // Removing sole line of 桥段 followed by a reference line must NOT stamp PartTitle onto the reference line.
    score
        .edit_lyric_structure(LyricStructureEdit::Remove { index: 1 })
        .unwrap();
    let exported = serde_json::to_value(&score).unwrap();
    assert_eq!(exported["Lines"][1]["IsReferenceLine"], true);
    assert!(exported["Lines"][1].get("PartTitle").is_none());
    assert!(exported["Lines"][1].get("RepeatCount").is_none());

    // Deleting the sole source line of 主歌 while → 反复 [主歌] still exists must be refused.
    assert!(
        score
            .edit_lyric_structure(LyricStructureEdit::Remove { index: 0 })
            .is_err()
    );
}

#[test]
fn compact_layout_validates_alternate_rows_and_deduplicates_seam_chords() {
    let mut score: Score = decode_json(
        r#"{
        "Lines": [
            {"Text":"前句","Chords":[{"Name":"C","Position":2,"BeforeChar":false}]},
            {"Text":"后句","Chords":[{"Name":"G","Position":0,"BeforeChar":true},{"Name":"Am","Position":0,"BeforeChar":false}]}
        ]
    }"#
        .as_bytes(),
    )
    .unwrap();
    let bad: LyricStructureEdit = serde_json::from_value(serde_json::json!({
        "kind": "compactLayout",
        "rows": [
            {"text": "", "alternate": ["非法空主行"]},
            {"text": "后句", "alternate": []}
        ],
        "joins": []
    }))
    .unwrap();
    assert!(score.edit_lyric_structure(bad).is_err());

    let join: LyricStructureEdit = serde_json::from_value(serde_json::json!({
        "kind": "compactLayout",
        "rows": [
            {"text": "前句", "alternate": []},
            {"text": "后句", "alternate": []}
        ],
        "joins": [{"index": 0, "separator": ""}]
    }))
    .unwrap();
    score.edit_lyric_structure(join).unwrap();
    assert_eq!(score.lines.len(), 1);
    // Seam chords at offset 2: before_char=true must precede before_char=false, and duplicate (2, false) deduped.
    let chords = &score.lines[0].chords;
    assert_eq!(chords.len(), 2);
    assert_eq!((chords[0].position, chords[0].before_char), (2, true));
    assert_eq!((chords[1].position, chords[1].before_char), (2, false));
}
