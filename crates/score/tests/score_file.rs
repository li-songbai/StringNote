use stringnote_score::{Score, decode_score_file};

#[test]
fn recognizes_native_and_legacy_scores_without_losing_extensions() {
    let sample = decode_score_file(include_bytes!("../../../docs/samples/morning-window.xianpu.json")).unwrap();
    assert!(!sample.title.is_empty());
    assert!(!sample.lines.is_empty());
    assert!(!sample.tab_sections.is_empty());

    let legacy = decode_score_file(br#"{
        "Title":"Legacy", "CustomExtension":{"keep":true}, "mode":"vocal",
        "Lines":[{"Text":"lyric","Chords":[{"Name":"C","Position":0}],"CustomLine":"value"}],
        "TabSections":null
    }"#).unwrap();
    assert_eq!(legacy.lines[0].text, "lyric");
    let json = serde_json::to_value(legacy).unwrap();
    assert_eq!(json["CustomExtension"]["keep"], true);
    assert_eq!(json["mode"], "vocal");
    assert_eq!(json["Lines"][0]["CustomLine"], "value");
}

#[test]
fn accepts_native_blank_pure_tab_and_bom_prefixed_files() {
    for blank in [Score::new_lyric_score(), Score::default()] {
        let encoded = serde_json::to_vec(&blank).unwrap();
        assert_eq!(decode_score_file(&encoded).unwrap(), blank);
    }
    assert!(decode_score_file(br#"{"Title":"Blank","Lines":[]}"#).unwrap().lines.is_empty());
    let mut pure_tab = vec![0xef, 0xbb, 0xbf];
    pure_tab.extend(br#"{"Title":"Solo","tabSections":[{"bars":[{"Notes":[{"Fret":"3"}]}]}]}"#);
    let score = decode_score_file(&pure_tab).unwrap();
    assert!(score.lines.is_empty());
    assert_eq!(score.tab_sections[0].bars[0].notes[0].fret, "3");
}

#[test]
fn distinguishes_ai_results_legacy_backup_and_tab_fragments() {
    for draft in [
        br#"{"mode":"vocal","title":"Test","parts":[{"lines":[{"main":"[C]lyric"}]}]}"#.as_slice(),
        br#"{"Mode":"FINGERSTYLE","title":"Test","sections":[{"bars":[{"notes":[[0,1,"3"]]}]}]}"#,
        br#"{"tabs":[{"bars":[{"notes":[[0,1,"3"]]}]}]}"#,
    ] {
        assert!(decode_score_file(draft).unwrap_err().to_string().contains("AI 识谱与编排"));
    }
    for legacy in [br#"{"Songs":[]}"#.as_slice(), br#"{"songs":[{"Title":"Backup"}]}"#] {
        assert!(decode_score_file(legacy).unwrap_err().to_string().contains("导入旧版曲库"));
    }
    let fragment = br#"{"Title":"Fragment","ColumnsPerBar":8,"Bars":[{}]}"#;
    assert!(decode_score_file(fragment).unwrap_err().to_string().contains("导入六线谱片段"));
}

#[test]
fn disallows_title_only_arbitrary_and_malformed_json() {
    for unrelated in [
        br#"{}"#.as_slice(),
        br#"[]"#,
        br#"{"Title":"Project notes","Settings":{"language":"zh"}}"#,
        br#"{"Title":"Build log","Lines":[{"message":"ok"}]}"#,
        br#"{"Title":"Project","sections":[{"name":"overview"}]}"#,
    ] {
        assert!(decode_score_file(unrelated).unwrap_err().to_string().contains("不是弦笺单曲谱"));
    }
    assert!(decode_score_file(br#"{"Lines":[],"TabSections":"no"}"#).unwrap_err().to_string().contains("字段有误"));
    assert!(decode_score_file(br#"{"Lines":["#.as_slice()).unwrap_err().to_string().contains("JSON 格式有误"));
}
