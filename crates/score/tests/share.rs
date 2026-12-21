use std::io::Read;
use stringnote_score::{decode_legacy_share_v1, decode_legacy_share_v2};

#[test]
fn decodes_legacy_v1_score_and_rejects_truncated_payload() {
    let json = r#"{"Title":"旧版谱","Lines":[{"Text":"测试","Chords":[{"Name":"Am","Position":0}]}]}"#;
    let mut compressed = Vec::new();
    brotli::CompressorReader::new(json.as_bytes(), 4096, 11, 22)
        .read_to_end(&mut compressed)
        .unwrap();
    let score = decode_legacy_share_v1(&compressed).unwrap();
    assert_eq!(score.title, "旧版谱");
    assert_eq!(score.lines[0].chords[0].name, "Am");
    assert!(decode_legacy_share_v1(&compressed[..compressed.len() / 2]).is_err());

    let mut arbitrary = Vec::new();
    brotli::CompressorReader::new(br#"{"foo":1}"#.as_slice(), 4096, 11, 22)
        .read_to_end(&mut arbitrary)
        .unwrap();
    assert!(decode_legacy_share_v1(&arbitrary).is_err());
}

#[test]
fn decodes_v2_tab_expression_and_v5_timing_tail() {
    let mut raw = vec![0, 1, b'A', 0, 1, b'C', 0, 0, 1, 0xc0, 1, b'T', 2, 0x66];
    raw.extend([3, b'3', b'/', b'4', 1, 0, 0, 7, 1, 0x1b, 12, 3, 1, b'5']);
    raw.extend([1, 0, 1, b'C', 1, 0, 0xf1, 8, 1, 6, 1, b'A', 1, 0, 1]);
    raw.extend(0.5_f64.to_le_bytes());
    raw.extend(2.0_f64.to_le_bytes());
    raw.extend([0x80, 0, 3, 38, 45, 50, 55, 59, 64, 120, 0]);
    let mut envelope = b"XP\x05".to_vec();
    brotli::CompressorReader::new(raw.as_slice(), 4096, 11, 22)
        .read_to_end(&mut envelope).unwrap();
    envelope.extend(crc32fast::hash(&envelope).to_be_bytes());
    let score = serde_json::to_value(decode_legacy_share_v2(&envelope).unwrap()).unwrap();
    let section = &score["TabSections"][0];
    assert_eq!(section["OpenStringMidi"], serde_json::json!([38,45,50,55,59,64]));
    let bar = &section["Bars"][0];
    assert_eq!(bar["TimeSignature"], "3/4");
    assert_eq!(bar["PickupTicks"], 120);
    assert_eq!(bar["Marker"], "A");
    assert_eq!(bar["Notes"][0]["GraceFret"], "5");
    assert_eq!(bar["Notes"][0]["Technique"], 12);
    assert_eq!(bar["Notes"][0]["BendCurve"][0]["Semitones"], 2.0);
    assert_eq!(bar["ChordMarks"][0]["Text"], "C");
    assert_eq!(bar["ColumnMetas"][0]["TupletGroup"], 3);
    assert_eq!(section["Bars"][1]["Notes"], bar["Notes"]);
    assert!(section["Bars"][1]["PickupTicks"].is_null());
}

#[test]
fn rejects_legacy_v2_chord_dictionary_oom_amplification() {
    fn push_varint(out: &mut Vec<u8>, mut value: usize) {
        while value >= 0x80 {
            out.push(((value & 0x7f) as u8) | 0x80);
            value >>= 7;
        }
        out.push(value as u8);
    }
    // Header: flags=0, title="A", artist="", key="C", capo=0, lines=1 (flags=0, text="x"),
    // chords dict with 1 oversized 1024-byte entry, 1 chord referencing index 0.
    let mut raw = vec![0, 1, b'A', 0, 1, b'C', 0, 1, 0, 1, b'x', 1];
    push_varint(&mut raw, 1024);
    raw.extend(std::iter::repeat_n(b'C', 1024));
    raw.extend([1, 0, 0]);
    let mut envelope = b"XP\x05".to_vec();
    brotli::CompressorReader::new(raw.as_slice(), 4096, 11, 22)
        .read_to_end(&mut envelope)
        .unwrap();
    envelope.extend(crc32fast::hash(&envelope).to_be_bytes());
    assert!(decode_legacy_share_v2(&envelope).is_err());
}
