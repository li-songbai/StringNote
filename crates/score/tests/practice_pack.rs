use std::io::{Cursor, Write};
use stringnote_score::{PracticePack, Score, decode_json};
use zip::{CompressionMethod, ZipWriter, write::SimpleFileOptions};

const SCORE: &str = r#"{
    "Title": "测试曲谱",
    "Lines": [{
        "Text": "春🎸风",
        "AltLyrics": ["春日里"],
        "RepeatCount": 2,
        "Chords": [{"Name": "Am", "Position": 0, "BeforeChar": true}]
    }],
    "TabSections": [{"Kind": "Intro", "Bars": []}]
}"#;

fn archive(entries: &[(&str, &[u8])]) -> Cursor<Vec<u8>> {
    let mut writer = ZipWriter::new(Cursor::new(Vec::new()));
    let options = SimpleFileOptions::default().compression_method(CompressionMethod::Deflated);
    for (name, bytes) in entries {
        writer.start_file(*name, options).unwrap();
        writer.write_all(bytes).unwrap();
    }
    writer.finish().unwrap()
}

#[test]
fn imports_pack_and_edits_utf16_anchor_without_dropping_tab_data() {
    let metadata = br#"{"AudioEntry":"audio/track.wav","BaseBpm":96,"SyncOffsetSec":0.25,"LoopASec":1.5,"LoopBSec":8}"#;
    let pack = archive(&[
        ("song.xianpu.json", SCORE.as_bytes()),
        ("backing.json", metadata),
        ("audio/track.wav", b"RIFF"),
    ]);
    let mut pack = PracticePack::read(pack).unwrap();
    let backing = pack.backing.unwrap();
    assert_eq!(backing.base_bpm, 96);
    assert_eq!(backing.sync_offset_sec, 0.25);
    assert_eq!(backing.loop_b_sec, Some(8.0));
    assert_eq!(pack.audio.as_deref(), Some(b"RIFF".as_slice()));
    assert!(!pack.score.lines[0].move_chord(0, 2, true));
    assert!(pack.score.lines[0].move_chord(0, 3, false));

    let output = serde_json::to_value(&pack.score).unwrap();
    assert_eq!(output["TabSections"][0]["Kind"], "Intro");
    assert_eq!(output["Lines"][0]["RepeatCount"], 2);
    assert_eq!(output["Lines"][0]["Chords"][0]["Position"], 3);
    let reimported: Score = decode_json(output.to_string().as_bytes()).unwrap();
    assert_eq!(reimported, pack.score);
}

#[test]
fn rejects_missing_score_and_invalid_backing_path() {
    assert!(PracticePack::read(archive(&[("readme.txt", b"test")])).is_err());
    let pack = archive(&[
        ("song.xianpu.json", SCORE.as_bytes()),
        ("backing.json", br#"{"AudioEntry":"../track.wav"}"#),
    ]);
    assert!(PracticePack::read(pack).is_err());
}

#[test]
fn practice_archive_requires_the_same_score_structure_as_a_single_file() {
    let invalid = br#"{"mode":"electric_tab","title":"AI draft","sections":[{"bars":[{}]}]}"#;
    let error = PracticePack::read(archive(&[("song.xianpu.json", invalid)])).unwrap_err();
    assert!(error.to_string().contains("AI 识谱与编排"));
    let score_only = PracticePack::read(archive(&[("song.xianpu.json", SCORE.as_bytes())])).unwrap();
    assert_eq!(score_only.score.lines[0].text, "春🎸风");
    assert!(score_only.backing.is_none() && score_only.audio.is_none());
}

#[test]
fn declared_backing_must_be_present_and_non_empty_but_score_only_archive_is_valid() {
    let mut entries = vec![
        ("song.xianpu.json", SCORE.as_bytes()),
        ("backing.json", br#"{"AudioEntry":"audio/track.wav","BaseBpm":80}"#.as_slice()),
    ];
    for audio in [None, Some(b"".as_slice())] {
        if let Some(audio) = audio {
            entries.push(("audio/track.wav", audio));
        }
        let error = PracticePack::read(archive(&entries)).unwrap_err().to_string();
        assert!(error.contains("音频缺失或为空"), "{error}");
    }
    for metadata in [b"null".as_slice(), br#"{"AudioEntry":"","BaseBpm":80}"#] {
        let score_only = PracticePack::read(archive(&[
            ("song.xianpu.json", SCORE.as_bytes()), ("backing.json", metadata),
        ])).unwrap();
        assert!(score_only.backing.is_none() && score_only.audio.is_none());
    }
}
#[test]
fn rejects_too_many_pack_entries() {
    let mut writer = ZipWriter::new(Cursor::new(Vec::new()));
    for index in 0..33 {
        writer
            .start_file(index.to_string(), SimpleFileOptions::default())
            .unwrap();
    }
    assert!(PracticePack::read(writer.finish().unwrap()).is_err());
}

#[test]
fn edits_lyrics_and_keeps_pickup_and_utf16_anchors() {
    let mut score: Score = decode_json(SCORE.as_bytes()).unwrap();
    let line = &mut score.lines[0];
    let mut second: stringnote_score::ChordPlacement =
        decode_json(br#"{"Name":"F","Position":3}"#).unwrap();
    line.chords.push(second);
    second = decode_json(br#"{"Name":"G","Position":4}"#).unwrap();
    line.chords.push(second);
    line.edit_text("晚春🎸暖风\r\n");
    assert_eq!(line.text, "晚春🎸暖风");
    assert_eq!(
        line.chords
            .iter()
            .map(|chord| chord.position)
            .collect::<Vec<_>>(),
        [0, 5, 6]
    );
    assert_eq!(line.alt_lyrics, ["春日里"]);
}

#[test]
fn exports_edited_score_and_backing_in_legacy_zip_layout() {
    let mut score: Score = decode_json(SCORE.as_bytes()).unwrap();
    score.lines[0].edit_text("晚春🎸风");
    let audio = b"RIFF\0\0\0\0WAVEfixture".to_vec();
    let pack = PracticePack {
        score,
        backing: Some(
            decode_json(
                br#"{
            "AudioEntry":"audio/track.wav","BaseBpm":96,"SyncOffsetSec":0.125,
            "LoopASec":0.25,"LoopBSec":1.75,"UserKey":"Am","IsMinor":true
        }"#,
            )
            .unwrap(),
        ),
        audio: Some(audio.clone()),
    };
    let bytes = pack.into_archive().unwrap();
    let reopened = PracticePack::read(Cursor::new(bytes)).unwrap();
    assert_eq!(reopened.audio, Some(audio));
    assert_eq!(reopened.score.lines[0].text, "晚春🎸风");
    assert_eq!(serde_json::to_value(reopened.score).unwrap()["Bpm"], 96);
    let backing = reopened.backing.unwrap();
    assert_eq!(backing.schema_version, 1);
    assert_eq!(backing.audio_entry, "audio/backing.wav");
    assert_eq!(backing.sync_offset_sec, 0.125);
    assert_eq!(
        (backing.loop_a_sec, backing.loop_b_sec),
        (Some(0.25), Some(1.75))
    );
    assert_eq!(backing.user_key, "Am");
    assert!(backing.is_minor);
}
