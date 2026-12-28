//! P2-1 format compatibility corpus tests:
//! verifies legacy JSON aliases/BOM/nulls, unknown-field preservation across all 8
//! persisted levels (Score, LyricLine, ChordPlacement, TabSection, TabBar, TabNote,
//! TabColumnMeta, BackingMetadata), allowed normalizations, and complex TAB/volta/GP-route semantics.

use serde_json::Value;
use std::io::Cursor;
use stringnote_score::{
    BackingMetadata, PracticePack, Score, ScoreHeaderEdit, TabPlaybackLink, TabStrike, decode_json,
    decode_score_file,
};

fn corpus() -> Value {
    serde_json::from_str(include_str!("fixtures/format_compat_corpus.json"))
        .expect("format_compat_corpus.json must be valid JSON")
}

fn minimal_wav() -> Vec<u8> {
    let mut wav = Vec::with_capacity(64);
    wav.extend_from_slice(b"RIFF");
    wav.extend_from_slice(&56u32.to_le_bytes());
    wav.extend_from_slice(b"WAVEfmt ");
    wav.extend_from_slice(&16u32.to_le_bytes());
    wav.extend_from_slice(&1u16.to_le_bytes());
    wav.extend_from_slice(&2u16.to_le_bytes());
    wav.extend_from_slice(&8000u32.to_le_bytes());
    wav.extend_from_slice(&32000u32.to_le_bytes());
    wav.extend_from_slice(&4u16.to_le_bytes());
    wav.extend_from_slice(&16u16.to_le_bytes());
    wav.extend_from_slice(b"data");
    wav.extend_from_slice(&20u32.to_le_bytes());
    wav.resize(64, 0x33);
    wav
}

#[test]
fn p21_legacy_json_bom_aliases_nulls_and_all_7_unknown_extension_levels_roundtrip() {
    let fixture = corpus();
    let mut bom_payload = vec![0xEF, 0xBB, 0xBF];
    bom_payload.extend_from_slice(
        serde_json::to_vec(&fixture["legacyScoreWithNullsAliasesAndExtensions"])
            .unwrap()
            .as_slice(),
    );

    let score = decode_score_file(&bom_payload).expect("legacy score with BOM & nulls must decode");

    // 1. Null-as-default semantics
    assert_eq!(score.title, "");
    assert_eq!(score.original_key, "");
    assert_eq!(score.selected_key, "G");
    assert_eq!(score.lines.len(), 2);
    assert!(score.lines[0].alt_lyrics.is_empty());
    assert!(!score.lines[0].chords[0].before_char);
    assert_eq!(score.lines[0].chords[0].shape_id, "");
    assert!(score.lines[0].chords[1].before_char);
    assert_eq!(score.lines[0].chords[1].position, 3);
    assert_eq!(score.lines[1].text, "");
    assert_eq!(score.lines[1].alt_lyrics, vec!["叠行第一句"]);
    assert!(score.lines[1].chords.is_empty());
    assert_eq!(score.tab_sections.len(), 1);
    assert_eq!(score.tab_sections[0].bars[0].notes[0].fret, "");
    assert!(!score.tab_sections[0].bars[0].column_metas[0].is_rest);

    // 2. Boundary-tolerant reading of string Bpm and integer Capo without mutating stored JSON
    assert_eq!(score.bpm(), Some(96));
    let preview = score.tab_preview(0).expect("tab preview with integer Capo=2");
    // String 1 (B3 = 59) fret 5 + Capo 2 = 66
    let harmonic_note = preview
        .iter()
        .flat_map(|step| step.notes.iter())
        .find(|note| note.string == 1)
        .expect("harmonic note on string 1");
    assert_eq!(harmonic_note.pitch, 59 + 5 + 2);

    // 3. Re-serialization normalizes camelCase aliases to canonical PascalCase while preserving ALL 7 unknown levels
    let reserialized = serde_json::to_value(&score).unwrap();
    assert_eq!(reserialized["OriginalKey"], "");
    assert_eq!(reserialized["SelectedKey"], "G");
    assert!(reserialized.get("originalKey").is_none());
    assert!(reserialized.get("tabSections").is_none());

    assert_eq!(reserialized["LegacyWpfId"], 202601);
    assert_eq!(
        reserialized["FutureScoreMeta"],
        serde_json::json!({ "engine": "dotnet-1.9", "tags": ["compat", "v1"] })
    );
    assert_eq!(reserialized["Lines"][0]["LegacyLineFlag"], "keep-line-ext");
    assert_eq!(reserialized["Lines"][0]["PartTitle"], "主歌");
    assert_eq!(reserialized["Lines"][0]["RepeatCount"], 2);
    assert_eq!(reserialized["Lines"][0]["Chords"][0]["LegacyChordNote"], "keep-chord-ext");
    assert_eq!(reserialized["Lines"][1]["LegacySecondLine"], true);
    assert_eq!(reserialized["TabSections"][0]["LegacySectionTag"], "keep-section-ext");
    assert_eq!(reserialized["TabSections"][0]["Bars"][0]["LegacyBarTag"], "keep-bar-ext");
    assert_eq!(
        reserialized["TabSections"][0]["Bars"][0]["Notes"][0]["LegacyNoteTag"],
        "keep-note-ext"
    );
    assert_eq!(
        reserialized["TabSections"][0]["Bars"][0]["ColumnMetas"][0]["LegacyMetaTag"],
        "keep-meta-ext"
    );
    // Raw legacy integer Capo & string Bpm stay unmutated until explicit edit
    assert_eq!(reserialized["Capo"], 2);
    assert_eq!(reserialized["Bpm"], "96");

    // 4. Pure-TAB score with explicit `"Lines": null` and Chinese `"Capo": "二品"`
    let pure_tab_bytes = serde_json::to_vec(&fixture["legacyPureTabWithNullLines"]).unwrap();
    let pure_tab = decode_score_file(&pure_tab_bytes).expect("pure TAB with Lines:null must decode");
    assert!(pure_tab.lines.is_empty());
    assert_eq!(pure_tab.tab_sections.len(), 1);
    let pure_steps = pure_tab.tab_preview(0).expect("pure tab preview with Chinese Capo");
    // String 0 (high E4 = 64) fret 3 + Chinese Capo "二品" (+2) = 69
    assert_eq!(pure_steps[0].notes[0].pitch, 64 + 3 + 2);
}

#[test]
fn p21_header_missing_vs_empty_and_bpm_zero_semantics_stay_distinct() {
    let mut score = Score::default();
    assert_eq!(score.bpm(), None);

    // Explicit empty Capo (0) on a missing-Capo score reports changed=true once, then no-op
    assert!(score.edit_header_changed(ScoreHeaderEdit::Capo { fret: 0 }).unwrap());
    assert!(!score.edit_header_changed(ScoreHeaderEdit::Capo { fret: 0 }).unwrap());
    assert_eq!(serde_json::to_value(&score).unwrap()["Capo"], "");

    // Explicit Bpm=0 clears/unset BPM; missing vs explicit 0 reports changed once, then no-op
    assert!(score.edit_header_changed(ScoreHeaderEdit::Bpm { value: 0 }).unwrap());
    assert!(!score.edit_header_changed(ScoreHeaderEdit::Bpm { value: 0 }).unwrap());
    assert_eq!(score.bpm(), None);
    assert_eq!(serde_json::to_value(&score).unwrap()["Bpm"], 0);

    // Valid BPM sets numeric value and reports changed
    assert!(score.edit_header_changed(ScoreHeaderEdit::Bpm { value: 108 }).unwrap());
    assert_eq!(score.bpm(), Some(108));
}

#[test]
fn p21_backing_metadata_nulls_normalizations_and_unknown_fields_survive_practice_pack_roundtrip() {
    let fixture = corpus();
    let score: Score = decode_json(
        serde_json::to_vec(&fixture["complexRoundTripScore"])
            .unwrap()
            .as_slice(),
    )
    .unwrap();
    let backing: BackingMetadata = decode_json(
        serde_json::to_vec(&fixture["backingMetadataWithNullsAndExtensions"])
            .unwrap()
            .as_slice(),
    )
    .expect("BackingMetadata with null strings/bool and unknown fields must decode");

    assert_eq!(backing.title, "");
    assert_eq!(backing.detected_key, "");
    assert_eq!(backing.user_key, "");
    assert!(!backing.is_minor);
    assert_eq!(
        backing.other.get("LegacyAudioSource"),
        Some(&serde_json::json!("wpf-1.9"))
    );
    assert_eq!(
        backing.other.get("CustomCueMarkers"),
        Some(&serde_json::json!([0.5, 2.0, 3.25]))
    );

    let wav = minimal_wav();
    let archive_bytes = PracticePack {
        score: score.clone(),
        backing: Some(backing),
        audio: Some(wav.clone()),
    }
    .into_archive()
    .expect("export practice pack");

    let reopened = PracticePack::read(Cursor::new(archive_bytes)).expect("reopen practice pack");
    assert_eq!(reopened.audio.as_deref(), Some(wav.as_slice()));
    let meta = reopened.backing.expect("backing metadata present");

    // Allowed archive normalizations:
    assert_eq!(meta.schema_version, 1);
    assert_eq!(meta.audio_entry, "audio/backing.wav");
    assert_eq!(meta.original_file_name, "晨光-伴奏.wav");
    assert_eq!(meta.title, "晨雾灯塔");
    assert_eq!(meta.sync_offset_sec, 0.126); // 0.1256 rounded to millisecond
    assert_eq!(meta.speed_ratio, Some(0.85));
    assert_eq!((meta.loop_a_sec, meta.loop_b_sec), (Some(0.5), Some(3.25)));

    // Unknown fields MUST survive PracticePack archive round-trip:
    assert_eq!(
        meta.other.get("LegacyAudioSource"),
        Some(&serde_json::json!("wpf-1.9"))
    );
    assert_eq!(
        meta.other.get("CustomCueMarkers"),
        Some(&serde_json::json!([0.5, 2.0, 3.25]))
    );
}

#[test]
fn p21_complex_score_utf16_chords_tab_techniques_volta_and_gp_routes_preserve_playback_semantics() {
    let fixture = corpus();
    let raw = serde_json::to_vec(&fixture["complexRoundTripScore"]).unwrap();
    let score = decode_score_file(&raw).expect("decode complex score");

    // 1. UTF-16 chord positions & BeforeChar semantics:
    // "夜🎸风e\u{0301}起" UTF-16 offsets: 夜(0..1), 🎸(1..3), 风(3..4), e(4..5), \u{0301}(5..6), 起(6..7) => end=7
    assert_eq!(score.lines[0].text.encode_utf16().count(), 7);
    assert_eq!(score.lines[0].chords.len(), 4);
    assert_eq!((score.lines[0].chords[0].position, score.lines[0].chords[0].before_char), (0, true));
    assert_eq!((score.lines[0].chords[1].position, score.lines[0].chords[1].before_char), (3, false));
    assert_eq!((score.lines[0].chords[2].position, score.lines[0].chords[2].before_char), (3, true));
    assert_eq!((score.lines[0].chords[3].position, score.lines[0].chords[3].before_char), (7, false));

    // Reject mid-surrogate UTF-16 offset (offset 2 splits 🎸)
    let mut clone_for_move = score.clone();
    assert!(!clone_for_move.lines[0].move_chord(1, 2, false));
    assert!(clone_for_move.lines[0].move_chord(1, 3, true));

    // 2. Section 0: volta repeat route [0, 1, 0, 2] + complex techniques + custom tuning + CapoFretOverride
    let steps_s0 = score.tab_preview(0).expect("section 0 tab preview");
    let mut bar_visits: Vec<(usize, usize)> = Vec::new();
    for step in &steps_s0 {
        let pair = (step.bar, step.visit);
        if bar_visits.last() != Some(&pair) {
            bar_visits.push(pair);
        }
    }
    assert_eq!(bar_visits, vec![(0, 0), (1, 1), (0, 2), (2, 3)]);

    // Verify grace note, HammerOn, custom BendPoints + Vibrato, PullOff, Tie, DeadString, Rest, 3/4 meter
    let first_step = &steps_s0[0];
    assert!(first_step.accent);
    assert!(first_step.let_ring);
    assert!(first_step.strum_interval_ms > 0);
    assert_eq!(first_step.notes[0].link_to_next, TabPlaybackLink::HammerOn);
    assert_eq!(first_step.notes[0].grace, Some((64 + 3 + 1, TabPlaybackLink::Slide)));

    let bend_step = &steps_s0[1];
    assert!(bend_step.palm_mute);
    let effect = bend_step.notes[0]
        .pitch_effect
        .as_ref()
        .expect("custom bend curve + vibrato");
    assert_eq!(effect.curve, vec![(0.0, 0.0), (0.4, 2.0), (1.0, 2.0)]);
    assert!(effect.vibrato.is_some());
    assert_eq!(bend_step.notes[0].link_to_next, TabPlaybackLink::PullOff);

    let tie_step = &steps_s0[2];
    assert_eq!(tie_step.notes[0].link_to_next, TabPlaybackLink::Tie);

    assert!(steps_s0.iter().any(|s| s.bar == 1 && s.strike == TabStrike::DeadString));
    assert!(steps_s0.iter().any(|s| s.bar == 1 && s.is_rest));
    assert_eq!(score.tab_sections[0].playback_meter(0), (4, 4));
    assert_eq!(score.tab_sections[0].playback_meter(2), (3, 4));

    // 3. Section 1: GP imported route [0, 1, 0, 2]
    let steps_s1 = score.tab_preview(1).expect("section 1 GP route preview");
    let mut gp_bars: Vec<usize> = Vec::new();
    for step in &steps_s1 {
        if gp_bars.last() != Some(&step.bar) {
            gp_bars.push(step.bar);
        }
    }
    assert_eq!(gp_bars, vec![0, 1, 0, 2]);

    // 4. JSON round-trip preserves exact Score & exact expanded TabPlaybackStep sequences
    let reencoded = serde_json::to_vec(&score).unwrap();
    let decoded_again = decode_score_file(&reencoded).unwrap();
    assert_eq!(decoded_again, score);
    assert_eq!(decoded_again.tab_preview(0).unwrap(), steps_s0);
    assert_eq!(decoded_again.tab_preview(1).unwrap(), steps_s1);
}
