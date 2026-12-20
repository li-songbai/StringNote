use serde_json::json;
use stringnote_score::Score;

#[test]
fn imports_timed_lyrics_and_legacy_metadata() {
    let source = "[ti:示例]\n[ar:歌手]\n原调：G / 选调：F♯m / Capo 2品\n[00:20][00:40.05]<00:20.1>后句\n[00:10][主歌]\n[00:11]前句\n[00:12]编曲：某人";
    let score = Score::import_lyrics(source.as_bytes(), "文件名").unwrap();
    assert_eq!(score.title, "示例");
    assert_eq!(score.artist(), "歌手");
    assert_eq!(score.original_key, "G");
    assert_eq!(score.selected_key, "F#m");
    let exported = serde_json::to_value(&score).unwrap();
    assert_eq!(exported["Capo"], "2");
    assert_eq!(exported["Lines"][0]["PartTitle"], "主歌");
    assert_eq!(exported["Lines"][0]["Text"], "前句");
    assert_eq!(exported["Lines"][1]["Text"], "后句");
    assert_eq!(exported["Lines"][2]["Text"], "后句");
}

#[test]
fn imports_gbk_plain_text_and_uses_only_blank_lines_to_split_crlf_sections() {
    let (bytes, _, _) = encoding_rs::GBK.encode("第一行\r\n第二行\r\n\r\n第三行");
    let score = Score::import_lyrics(&bytes, "歌词").unwrap();
    assert_eq!(score.title, "歌词");
    let lines = &serde_json::to_value(score).unwrap()["Lines"];
    assert_eq!(lines[0]["PartTitle"], "段落 1");
    assert_eq!(lines[1]["PartTitle"], json!(null));
    assert_eq!(lines[2]["PartTitle"], "段落 2");
    assert!(Score::import_lyrics(b"RIFF\0\0", "音频").is_err());
}

#[test]
fn normalizes_chinese_numeral_and_no_capo_metadata() {
    let score = Score::import_lyrics("原调：D  选调：C  变调夹：二品\n第一句歌词".as_bytes(), "中文变调夹").unwrap();
    assert_eq!(serde_json::to_value(&score).unwrap()["Capo"], "2");

    let high = Score::import_lyrics("变调夹：十二品\n第一句歌词".as_bytes(), "高品").unwrap();
    assert_eq!(serde_json::to_value(&high).unwrap()["Capo"], "12");

    let none = Score::import_lyrics("变调夹：不夹\n第一句歌词".as_bytes(), "不夹").unwrap();
    assert!(serde_json::to_value(&none).unwrap().get("Capo").is_none());
}
