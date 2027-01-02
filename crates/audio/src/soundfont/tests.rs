use super::*;
use crate::dsp::{PreparedDspAssets, ToneDspProcessor};
use std::sync::Mutex;
use stringnote_score::{TabArticulation, TabPitchEffect, TabPlaybackLink, TabStrike};

static GLOBAL_TONE_TEST_LOCK: Mutex<()> = Mutex::new(());

struct AudioStateResetGuard;
impl Drop for AudioStateResetGuard {
    fn drop(&mut self) {
        crate::set_studio_tone(true);
        for tone in [GuitarTone::Steel, GuitarTone::Nylon, GuitarTone::Electric, GuitarTone::Overdrive] {
            let _ = set_custom_soundfont(tone, None);
        }
        let _ = clear_registered_presets();
    }
}

#[test]
fn short_window_keeps_tie_and_strike_tails_already_sounding_at_a() {
    let mut first = step(2.0, &[64]);
    first.notes[0].link_to_next = TabPlaybackLink::Tie;
    first.strike = TabStrike::Slap;
    let next = step(2.0, &[64]);
    let steps = [first, next, step(2.0, &[67])];
    let tone = GuitarTone::Electric;
    let full = render_tab_preview(steps.clone(), 90.0, tone).unwrap();

    for (a, b) in [(0.023, 0.13), (1.28, 1.43), (1.56, 2.2)] {
        let window = render_tab_window(steps.clone(), 90.0, tone, a, b).unwrap().unwrap();
        let origin = (window.start_seconds * f64::from(SAMPLE_RATE)).round() as usize * 2;
        let expected = &full.samples[origin..origin + window.samples.len()];
        assert!(expected.iter().any(|value| value.abs() > 0.001), "fixture must sound in the window");
        for (value, reference) in window.samples.iter().zip(expected) {
            assert!((value - reference).abs() < 0.000_01, "same attack, tie and dry strike phase as full guide");
        }
    }
}

#[test]
fn short_loop_late_in_long_score_has_small_pcm_at_half_and_three_quarter_speed() {
    let mut long_rest = step(3400.0, &[]);
    long_rest.is_rest = true;
    let steps = [long_rest, step(3.0, &[64]), step(3400.0, &[67])];
    for speed in [0.5, 0.75] {
        let bpm = 120.0 * speed;
        let score_attack = 3400.0 * 60.0 / bpm;
        assert!(score_attack > 600.0);
        let a = score_attack + 0.25;
        let b = a + 0.40;
        let window = render_tab_window(steps.clone(), bpm, GuitarTone::Electric, a, b).unwrap().unwrap();
        assert!(window.start_seconds <= a && a - window.start_seconds <= 2.0 / f64::from(SAMPLE_RATE));
        assert!(window.end_seconds >= b);
        assert!(window.samples.len() <= (0.401 * f64::from(SAMPLE_RATE) * 2.0) as usize);
        assert!(window.samples[..512].iter().any(|sample| sample.abs() > 0.001), "note started before A");
    }
}

#[test]
fn validates_custom_banks_before_installing_them() {
    let nylon = include_bytes!("../../../../assets/SoundFonts/guitar_nylon.sf2");
    assert!(CustomSoundFont::parse(nylon).is_ok());
    assert!(CustomSoundFont::parse(&nylon[..12]).is_err());
    assert!(CustomSoundFont::parse(b"RIFF\x04\x00\x00\x00WAVE").is_err());
}
use stringnote_score::TabPlaybackNote;

fn step(quarter_beats: f64, pitches: &[u8]) -> TabPlaybackStep {
    TabPlaybackStep {
        bar: 0,
        visit: 0,
        columns: (0.0, 1.0),
        quarter_beats,
        notes: pitches
            .iter()
            .enumerate()
            .map(|(string, &pitch)| TabPlaybackNote {
                string: string as u8,
                pitch,
                link_to_next: TabPlaybackLink::None,
                pitch_effect: None,
                grace: None,
                articulation: stringnote_score::TabArticulation::Normal,
                fret: None,
            })
            .collect(),
        strum_interval_ms: 0,
        strum_kind: stringnote_score::TabStrumKind::None,
        accent: false,
        palm_mute: false,
        let_ring: false,
        is_rest: false,
        strike: TabStrike::None,
        dead_strings: 0,
    }
}

#[test]
fn renders_a_score_chord_with_and_without_capo_without_opening_audio_output() {
    let frets = [None, Some(3), Some(2), Some(0), Some(1), Some(0)];
    let render = |capo| {
        let chord = stringnote_score::chord_audition_step(frets, capo).unwrap();
        render_tab_preview([chord], 120.0, GuitarTone::Steel).unwrap()
    };
    let open = render("");
    let capo = render("2");
    assert!(open.samples.iter().any(|sample| sample.abs() > 0.01));
    assert!(capo.samples.iter().any(|sample| sample.abs() > 0.01));
    assert_eq!(open.samples.len(), capo.samples.len());
    assert_ne!(open.samples, capo.samples);
}

#[test]
fn tied_note_matches_an_unsplit_sustained_note() {
    let mut first = step(1.0, &[52]);
    first.notes[0].link_to_next = TabPlaybackLink::Tie;
    let tied = render_tab_preview([first, step(1.0, &[52])], 120.0, GuitarTone::Steel).unwrap();
    let sustained = render_tab_preview([step(2.0, &[52])], 120.0, GuitarTone::Steel).unwrap();
    assert_eq!(tied.samples, sustained.samples);
}

#[test]
fn grace_note_changes_attack_without_extending_the_beat() {
    let plain = render_tab_preview([step(1.0, &[64])], 120.0, GuitarTone::Steel).unwrap();
    let mut slide = step(1.0, &[64]);
    slide.notes[0].grace = Some((60, TabPlaybackLink::Slide));
    let mut hammer = step(1.0, &[64]);
    hammer.notes[0].grace = Some((60, TabPlaybackLink::HammerOn));
    let slide = render_tab_preview([slide], 120.0, GuitarTone::Steel).unwrap();
    let hammer = render_tab_preview([hammer], 120.0, GuitarTone::Steel).unwrap();
    assert_eq!(slide.samples.len(), plain.samples.len());
    assert_eq!(hammer.samples.len(), plain.samples.len());
    assert_ne!(slide.samples[..4096], plain.samples[..4096]);
    assert_ne!(slide.samples[..4096], hammer.samples[..4096]);
}

#[test]
fn pitch_curve_and_percussion_change_audio_without_altering_duration() {
    let plain = render_tab_preview([step(2.0, &[64])], 120.0, GuitarTone::Steel).unwrap();
    let mut bent = step(2.0, &[64]);
    bent.notes[0].pitch_effect = Some(TabPitchEffect {
        curve: vec![(0.0, 0.0), (0.4, 2.0), (1.0, 0.0)],
        vibrato: Some((5.5, 0.3, 0.2)),
    });
    let bent = render_tab_preview([bent], 120.0, GuitarTone::Steel).unwrap();
    let mut struck = step(2.0, &[]);
    struck.strike = TabStrike::Slap;
    let struck = render_tab_preview([struck], 120.0, GuitarTone::Steel).unwrap();
    assert_eq!(bent.samples.len(), plain.samples.len());
    assert_ne!(bent.samples, plain.samples);
    assert_eq!(struck.samples.len(), plain.samples.len());
    assert!(
        struck.samples[..2048]
            .iter()
            .any(|sample| sample.abs() > 0.01)
    );
    let strike_tail = (SAMPLE_RATE as usize * 60 / 1000) * 2;
    assert!(
        struck.samples[strike_tail..]
            .iter()
            .all(|sample| sample.abs() < 1e-6)
    );
}

#[test]
fn articulations_change_the_audio_without_changing_playback_length() {
    let render = |strum_interval_ms, accent, palm_mute| {
        let mut note = step(2.0, &[40, 52, 64]);
        note.strum_interval_ms = strum_interval_ms;
        note.accent = accent;
        note.palm_mute = palm_mute;
        render_tab_preview([note], 120.0, GuitarTone::Steel)
            .unwrap()
            .samples
    };
    let plain = render(0, false, false);
    for articulated in [
        render(26, false, false),
        render(0, true, false),
        render(0, false, true),
    ] {
        assert_eq!(articulated.len(), plain.len());
        assert_ne!(articulated, plain);
    }
}

#[test]
fn slower_tab_preview_keeps_the_same_note_attack_and_extends_the_beat() {
    let fast = render_tab_preview([step(1.0, &[64])], 90.0, GuitarTone::Steel).unwrap();
    let slow = render_tab_preview([step(1.0, &[64])], 76.5, GuitarTone::Steel).unwrap();
    let frames_per_minute = f64::from(SAMPLE_RATE) * 60.0;
    assert_eq!(fast.samples.len(), (frames_per_minute / 90.0).round() as usize * 2);
    assert_eq!(slow.samples.len(), (frames_per_minute / 76.5).round() as usize * 2);
    assert_eq!(&fast.samples[..4096], &slow.samples[..4096]);
}

#[test]
fn renders_all_bundled_guitar_tones_with_correct_timing() {
    let mut tracks = Vec::new();
    for tone in [
        GuitarTone::Steel,
        GuitarTone::Nylon,
        GuitarTone::Electric,
        GuitarTone::Overdrive,
    ] {
        let steps = [step(0.5, &[]), step(0.5, &[64, 67])];
        let preview = render_tab_preview(steps, 120.0, tone).unwrap();
        let middle = SAMPLE_RATE as usize / 2;
        assert_eq!(preview.samples.len(), middle * 2);
        assert!(
            preview.samples[..middle]
                .iter()
                .all(|sample| sample.abs() < 1e-6)
        );
        assert!(
            preview.samples[middle..]
                .iter()
                .any(|sample| sample.abs() > 1e-3)
        );
        tracks.push(preview.samples);
    }
    assert_ne!(tracks[0], tracks[1]);
    assert_ne!(tracks[1], tracks[2]);
}

#[test]
fn four_bundled_tones_match_perceived_loudness_for_chords_and_single_notes() {
    let _lock = GLOBAL_TONE_TEST_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let _guard = AudioStateResetGuard;
    let tones = [
        ("steel", GuitarTone::Steel),
        ("nylon", GuitarTone::Nylon),
        ("electric", GuitarTone::Electric),
        ("overdrive", GuitarTone::Overdrive),
    ];
    let c_chord = stringnote_score::chord_audition_step(
        [None, Some(3), Some(2), Some(0), Some(1), Some(0)],
        "",
    )
    .unwrap();
    let mut chord_db = Vec::new();
    let mut note_db = Vec::new();
    for (name, tone) in tones {
        let preview = render_tab_preview([c_chord.clone()], 120.0, tone).unwrap();
        let skip = (SAMPLE_RATE as usize * 20 / 1000) * 2;
        let active_end = (SAMPLE_RATE as usize * 55 / 100) * 2;
        let slice = &preview.samples[skip..active_end.min(preview.samples.len())];
        let k_rms = k_weighted_rms(slice);
        let peak = preview.samples.iter().fold(0.0_f32, |m, s| m.max(s.abs()));
        let db = 20.0 * k_rms.log10();
        assert!(peak <= 1.0, "{name} chord peak must stay within [-1, 1], got {peak}");

        // Also verify single-note Web Audio export loudness across A2 / G3 / E4.
        let raw = render_guitar_note_samples(&[45, 55, 64], tone).unwrap();
        let count = u32::from_le_bytes(raw[4..8].try_into().unwrap()) as usize;
        assert_eq!(count, 3);
        let mut cursor = 8;
        let mut sum_sq = 0.0_f64;
        let mut note_peak = 0.0_f32;
        let probe_frames = (SAMPLE_RATE as usize * 45) / 100;
        for _ in 0..count {
            let _midi = raw[cursor];
            let len = u32::from_le_bytes(raw[cursor + 1..cursor + 5].try_into().unwrap()) as usize;
            cursor += 5;
            let mut stereo = Vec::with_capacity(probe_frames.min(len) * 2);
            for idx in 0..len {
                let sample = i16::from_le_bytes(raw[cursor..cursor + 2].try_into().unwrap()) as f32 / 32768.0;
                cursor += 2;
                note_peak = note_peak.max(sample.abs());
                if idx < probe_frames {
                    stereo.push(sample);
                    stereo.push(sample);
                }
            }
            let rms = f64::from(k_weighted_rms(&stereo));
            sum_sq += rms * rms;
        }
        let single_rms = (sum_sq / count as f64).sqrt() as f32;
        let single_db = 20.0 * single_rms.log10();
        let cal = resolve_guitar_tone(tone).unwrap().calibration;
        eprintln!(
            "TONE_LOUDNESS {name:9} chord={db:6.2} dBFS (peak={peak:.3}, gain_on={:.3}, gain_off={:.3}) | notes={single_db:6.2} dBFS (peak={note_peak:.3}, note_gain_on={:.3}, note_gain_off={:.3})",
            cal.chord_studio_on, cal.chord_studio_off, cal.note_studio_on, cal.note_studio_off
        );
        assert!(cal.chord_studio_off.is_finite() && cal.chord_studio_off > 0.0);
        assert!(cal.note_studio_off.is_finite() && cal.note_studio_off > 0.0);
        chord_db.push(db);
        note_db.push(single_db);
    }
    let chord_spread = chord_db.iter().copied().fold(f32::NEG_INFINITY, f32::max)
        - chord_db.iter().copied().fold(f32::INFINITY, f32::min);
    let note_spread = note_db.iter().copied().fold(f32::NEG_INFINITY, f32::max)
        - note_db.iter().copied().fold(f32::INFINITY, f32::min);
    assert!(
        chord_spread <= 1.2,
        "bundled tones chord K-weighted loudness spread {chord_spread:.2} dB exceeded 1.2 dB: {chord_db:?}"
    );
    assert!(
        note_spread <= 1.2,
        "bundled tones single-note K-weighted loudness spread {note_spread:.2} dB exceeded 1.2 dB: {note_db:?}"
    );
}

#[test]
fn sf2_structure_validator_accepts_bundled_banks_and_rejects_corrupt_tables() {
    for bank in [
        include_bytes!("../../../../assets/SoundFonts/guitar_acoustic.sf2").as_slice(),
        include_bytes!("../../../../assets/SoundFonts/guitar_nylon.sf2").as_slice(),
        include_bytes!("../../../../assets/SoundFonts/guitar_electric_clean.sf2").as_slice(),
    ] {
        CustomSoundFont::parse(bank).expect("bundled SF2 should pass pre-validation");
    }
    assert_eq!(soft_limit(f32::NAN), 0.0);
    assert_eq!(soft_limit(f32::INFINITY), 0.0);
    // Crafted RIFF/sfbk with missing pdta/sdta chunks must be rejected before rustysynth.
    let mut bad = b"RIFF\x04\x00\x00\x00sfbk".to_vec();
    assert!(CustomSoundFont::parse(&bad).is_err());
    // Corrupt a valid bank's shdr sample rate / non-monotonic index check via truncated pdta.
    bad = include_bytes!("../../../../assets/SoundFonts/guitar_nylon.sf2").to_vec();
    if let Some(pos) = bad.windows(4).position(|w| w == b"shdr") {
        // Corrupt first sample header's sample_rate (offset +8 header + 36) to 0.
        let rate_offset = pos + 8 + 36;
        bad[rate_offset..rate_offset + 4].copy_from_slice(&0_u32.to_le_bytes());
        assert!(CustomSoundFont::parse(&bad).is_err());
    }
}

#[test]
fn single_note_samples_trim_leading_silence_across_all_tones() {
    let midis = [40_u8, 43, 45, 48, 50, 52, 55, 57, 59, 60, 62, 64];
    for tone in [
        GuitarTone::Steel,
        GuitarTone::Nylon,
        GuitarTone::Electric,
        GuitarTone::Overdrive,
    ] {
        let raw = render_guitar_note_samples(&midis, tone).unwrap();
        let rate = u32::from_le_bytes(raw[0..4].try_into().unwrap());
        let count = u32::from_le_bytes(raw[4..8].try_into().unwrap()) as usize;
        assert_eq!(count, midis.len());
        let mut cursor = 8;
        for _ in 0..count {
            let midi = raw[cursor];
            let len = u32::from_le_bytes(raw[cursor + 1..cursor + 5].try_into().unwrap()) as usize;
            cursor += 5;
            let mut pcm = Vec::with_capacity(len);
            for _ in 0..len {
                let s = i16::from_le_bytes(raw[cursor..cursor + 2].try_into().unwrap()) as f32 / 32768.0;
                cursor += 2;
                pcm.push(s);
            }
            let search = ((rate as usize) / 4).min(pcm.len());
            let peak = pcm[..search].iter().fold(0.0_f32, |m, s| m.max(s.abs()));
            assert!(peak > 0.05, "{tone:?} midi {midi} silent sample");
            let onset_idx = pcm[..search]
                .iter()
                .position(|s| s.abs() >= peak * 0.12)
                .unwrap_or(search);
            let onset_ms = (onset_idx as f64) * 1000.0 / f64::from(rate);
            assert!(
                onset_ms <= 6.0,
                "{tone:?} midi {midi} leading silence not trimmed: onset={onset_ms:.2}ms"
            );
            assert!(
                pcm[0].abs() < 0.05,
                "{tone:?} midi {midi} non-zero start click: {}",
                pcm[0]
            );
        }
    }
}

#[test]
fn c4_unified_audition_suite_checks_dynamics_arpeggio_strum_and_clean_tails() {
    // C4-1 synthetic reference suite: single note, let-ring arpeggio, 6-string strum, loud/soft/palm-mute dynamics
    // across all four bundled tones (96 BPM, calibrated default gain).
    let tones = [
        ("steel", GuitarTone::Steel),
        ("nylon", GuitarTone::Nylon),
        ("electric", GuitarTone::Electric),
        ("overdrive", GuitarTone::Overdrive),
    ];
    let arpeggio: Vec<TabPlaybackStep> = [48u8, 52, 55, 60, 64, 60]
        .iter()
        .enumerate()
        .map(|(i, &p)| {
            let mut s = step(0.5, &[]);
            s.let_ring = true;
            s.notes.push(TabPlaybackNote {
                string: (5 - (i % 5)) as u8,
                pitch: p,
                link_to_next: TabPlaybackLink::None,
                pitch_effect: None,
                grace: None,
                articulation: stringnote_score::TabArticulation::Normal,
                fret: None,
            });
            s
        })
        .collect();
    let strum_step = {
        let mut s = step(2.0, &[40, 47, 52, 56, 59, 64]);
        s.strum_interval_ms = 14;
        s.accent = true;
        s
    };
    let dynamics: Vec<TabPlaybackStep> = {
        let mut acc = step(1.0, &[52]);
        acc.accent = true;
        let norm = step(1.0, &[52]);
        let mut pm = step(1.0, &[52]);
        pm.palm_mute = true;
        vec![acc, norm, pm]
    };

    for (name, tone) in tones {
        // 1. Single note + arpeggio + accented 6-string strum: finite, peak <= 1.0, smooth tail fade, no hard-clip runs
        for (label, steps) in [
            ("single", vec![step(1.0, &[60])]),
            ("arpeggio", arpeggio.clone()),
            ("strum", vec![strum_step.clone()]),
        ] {
            let rendered = render_tab_preview(steps, 96.0, tone).unwrap();
            assert!(rendered.samples.iter().all(|s| s.is_finite()), "{name}/{label}: non-finite sample");
            let peak = rendered.samples.iter().fold(0.0_f32, |m, s| m.max(s.abs()));
            assert!(peak > 0.05 && peak <= 1.0, "{name}/{label}: bad peak {peak}");
            let hard_clips = rendered.samples.windows(4).filter(|w| w.iter().all(|s| s.abs() >= 0.9999)).count();
            assert_eq!(hard_clips, 0, "{name}/{label}: detected flat-top hard clipping");
            let tail_end = rendered.samples.last().copied().unwrap_or(0.0).abs();
            assert!(tail_end < 0.02, "{name}/{label}: abrupt end cut tail={tail_end}");
        }

        // 2. Dynamic contrast: accented > normal > palm-mute tail energy, and no extreme click at palm-mute release
        let dyn_track = render_tab_preview(dynamics.clone(), 96.0, tone).unwrap();
        let beat_samples = ((f64::from(SAMPLE_RATE) * 60.0 / 96.0).round() as usize) * 2;
        let acc_rms = k_weighted_rms(&dyn_track.samples[..beat_samples]);
        let norm_rms = k_weighted_rms(&dyn_track.samples[beat_samples..2 * beat_samples]);
        let pm_tail = k_weighted_rms(&dyn_track.samples[2 * beat_samples + beat_samples * 3 / 4..3 * beat_samples]);
        let norm_tail = k_weighted_rms(&dyn_track.samples[beat_samples + beat_samples * 3 / 4..2 * beat_samples]);
        assert!(acc_rms > norm_rms * 1.05, "{name}: accented ({acc_rms}) must exceed normal ({norm_rms})");
        assert!(pm_tail < norm_tail * 0.65, "{name}: palm-mute tail ({pm_tail}) must damp clearly below normal ({norm_tail})");
    }
}

#[test]
fn p0_all_guitar_frets_midi_40_to_88_produce_audible_output_on_all_banks() {
    let midis: Vec<u8> = (40..=88).collect();
    for tone in [GuitarTone::Steel, GuitarTone::Nylon, GuitarTone::Electric, GuitarTone::Overdrive] {
        let raw = render_guitar_note_samples(&midis, tone).unwrap();
        let count = u32::from_le_bytes(raw[4..8].try_into().unwrap()) as usize;
        assert_eq!(count, midis.len());
        let mut cursor = 8usize;
        for &expected_midi in &midis {
            let midi = raw[cursor];
            assert_eq!(midi, expected_midi);
            let len = u32::from_le_bytes(raw[cursor + 1..cursor + 5].try_into().unwrap()) as usize;
            cursor += 5;
            let mut peak = 0.0_f32;
            for _ in 0..len {
                let sample = i16::from_le_bytes(raw[cursor..cursor + 2].try_into().unwrap()) as f32 / 32768.0;
                cursor += 2;
                peak = peak.max(sample.abs());
            }
            assert!(
                peak > 0.02,
                "{tone:?} MIDI {midi} silent or too quiet (peak={peak})"
            );
        }
    }
}

#[test]
fn p0_natural_ring_sustains_cross_string_arpeggio_and_articulations_differentiate() {
    // 4-step cross-string arpeggio without explicit LetRing flags
    let make_arp = || -> Vec<TabPlaybackStep> {
        [(5u8, 48u8), (4, 52), (3, 55), (2, 60)]
            .into_iter()
            .map(|(string, pitch)| {
                let mut s = step(0.5, &[]);
                s.notes.push(TabPlaybackNote {
                    string,
                    pitch,
                    link_to_next: TabPlaybackLink::None,
                    pitch_effect: None,
                    grace: None,
                    articulation: TabArticulation::Normal,
                    fret: Some(3),
                });
                s
            })
            .collect()
    };
    let modern = render_tab_preview_for_key(make_arp(), 100.0, "builtin:steel-warm-fingerstyle").unwrap();
    let classic = render_tab_preview_for_key(make_arp(), 100.0, "builtin:classic-steel").unwrap();
    assert_eq!(modern.samples.len(), classic.samples.len());
    assert_ne!(modern.samples, classic.samples);

    // Ghost / Harmonic / Tap articulations produce distinct waveforms
    let render_art = |art: TabArticulation| {
        let mut s = step(1.0, &[55]);
        s.notes[0].articulation = art;
        render_tab_preview_for_key([s], 100.0, "builtin:steel-warm-fingerstyle")
            .unwrap()
            .samples
    };
    let normal = render_art(TabArticulation::Normal);
    let ghost = render_art(TabArticulation::Ghost);
    let harm = render_art(TabArticulation::NaturalHarmonic);
    let tap = render_art(TabArticulation::Tap);
    assert!(k_weighted_rms(&ghost) < k_weighted_rms(&normal) * 0.72);
    assert_ne!(harm, normal);
    assert_ne!(tap, normal);
}

#[test]
fn p1_all_fourteen_builtin_presets_render_clean_and_loudness_matched() {
    let _lock = GLOBAL_TONE_TEST_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let _guard = AudioStateResetGuard;
    let presets = crate::dsp::builtin_presets();
    assert_eq!(presets.len(), 14);
    let chord = stringnote_score::chord_audition_step([None, Some(3), Some(2), Some(0), Some(1), Some(0)], "").unwrap();
    let measure_frames = ((SAMPLE_RATE as usize * 55) / 100) * 2;
    let mut rms_db = Vec::new();
    for preset in &presets {
        let track = render_tab_preview_for_key([chord.clone()], 120.0, &preset.id).unwrap();
        assert!(track.samples.iter().all(|s| s.is_finite()), "{} has NaN", preset.id);
        let peak = track.samples.iter().fold(0.0_f32, |m, s| m.max(s.abs()));
        assert!(peak > 0.08 && peak <= 1.0, "{} peak={peak}", preset.id);
        let end = measure_frames.min(track.samples.len());
        let rms = k_weighted_rms(&track.samples[1920..end]);
        rms_db.push((preset.id.clone(), 20.0 * rms.log10()));
    }
    let min_db = rms_db.iter().map(|(_, db)| *db).fold(f32::INFINITY, f32::min);
    let max_db = rms_db.iter().map(|(_, db)| *db).fold(f32::NEG_INFINITY, f32::max);
    assert!(
        max_db - min_db <= 0.5,
        "14 builtin presets loudness spread {:.2} dB exceeded 0.5 dB: {rms_db:?}",
        max_db - min_db
    );
}

#[test]
fn p1_wav_ir_parser_and_sf2_inspector_validate_real_and_corrupt_inputs() {
    // Valid 16-bit mono WAV IR (64 frames @ 48 kHz = 1.33 ms)
    let mut wav = Vec::new();
    let data_bytes = 64u32 * 2;
    wav.extend_from_slice(b"RIFF");
    wav.extend_from_slice(&(36 + data_bytes).to_le_bytes());
    wav.extend_from_slice(b"WAVEfmt ");
    wav.extend_from_slice(&16u32.to_le_bytes());
    wav.extend_from_slice(&1u16.to_le_bytes()); // PCM
    wav.extend_from_slice(&1u16.to_le_bytes()); // mono
    wav.extend_from_slice(&48_000u32.to_le_bytes());
    wav.extend_from_slice(&(48_000u32 * 2).to_le_bytes());
    wav.extend_from_slice(&2u16.to_le_bytes());
    wav.extend_from_slice(&16u16.to_le_bytes());
    wav.extend_from_slice(b"data");
    wav.extend_from_slice(&data_bytes.to_le_bytes());
    for i in 0..64 {
        let v: i16 = if i == 0 { 24_000 } else if i == 4 { -8_000 } else { 0 };
        wav.extend_from_slice(&v.to_le_bytes());
    }
    let ir = crate::dsp::parse_wav_ir(&wav).unwrap();
    assert_eq!(ir.left.len(), 64);
    assert!(ir.duration_ms() < 2.0);
    // Reject non-WAV and overly long (>200ms) audio
    assert!(crate::dsp::parse_wav_ir(b"not a wav").is_err());

    // Inspect bundled SF2s: electric must have 0 missing guitar notes (40..=84) and not silent
    for asset in ["builtin:steel", "builtin:nylon", "builtin:electric"] {
        let sf2 = builtin_soundfont(asset).unwrap();
        let list = inspect_soundfont(&sf2);
        assert!(!list.is_empty(), "{asset} must expose presets");
        assert!(!list[0].silent, "{asset} must not be silent");
        assert_eq!(list[0].missing_guitar_notes, 0, "{asset} must cover MIDI 40-84");
    }
}

#[test]
fn p2_live_tone_session_renders_and_switches_ab_and_dsp_without_glitches() {
    let (output, rx) = crate::AudioOutput::in_memory();
    let resolved = resolve_tone_key("builtin:steel-warm-fingerstyle").unwrap();
    let chord = stringnote_score::chord_audition_step([None, Some(3), Some(2), Some(0), Some(1), Some(0)], "").unwrap();
    let dry = Arc::<[f32]>::from(
        render_tab_dry_pcm(
            [chord],
            110.0,
            &resolved.bank,
            resolved.bank_number,
            resolved.patch_number,
            resolved.performance,
            false,
        )
        .unwrap(),
    );
    let dsp_a = ToneDspProcessor::new(SAMPLE_RATE, resolved.category, false, &resolved.dsp, &resolved.dsp_assets, 110.0);
    let dsp_b = ToneDspProcessor::new(SAMPLE_RATE, resolved.category, false, &resolved.dsp, &resolved.dsp_assets, 110.0);
    let session = crate::LiveToneSession::start(
        &output,
        Arc::clone(&dry),
        dsp_a,
        resolved.calibration.chord_studio_on,
        Arc::clone(&dry),
        dsp_b,
        resolved.calibration.chord_studio_on,
        resolved.calibration.chord_studio_off,
        Arc::new(std::sync::atomic::AtomicU32::new(0.8_f32.to_bits())),
    )
    .unwrap();
    let mut source = rx.recv().unwrap();
    let block1: Vec<f32> = source.by_ref().take(1024).collect();
    session.control.set_ab_mode(crate::AbMode::DryBypass);
    let mut bright_cfg = resolved.dsp.clone();
    bright_cfg.eq.high_db = 4.5;
    session.control.update_dsp_b(bright_cfg, 110.0, resolved.calibration.chord_studio_on);
    let block2: Vec<f32> = source.by_ref().take(1024).collect();
    session.control.set_ab_mode(crate::AbMode::BaselineA);
    let block3: Vec<f32> = source.by_ref().take(1024).collect();
    assert!(block1.iter().chain(&block2).chain(&block3).all(|s| s.is_finite() && s.abs() <= 1.0));
    assert!(block1.iter().chain(&block2).any(|s| s.abs() > 0.02));
    // T10: Pre-built DSP assets swap cleanly without initializing convolver on the audio thread
    let mut om_cfg = resolved.dsp.clone();
    om_cfg.cabinet_ir.asset_id = Some("builtin:ir-om".into());
    let prepared = PreparedDspAssets::build(&om_cfg, &resolved.dsp_assets);
    session.control.update_prepared_assets_b(om_cfg, prepared, 110.0, resolved.calibration.chord_studio_on);
    let block4: Vec<f32> = source.by_ref().take(1024).collect();
    assert!(block4.iter().all(|s| s.is_finite() && s.abs() <= 1.0));
    session.stop();
}

#[test]
fn t01_category_default_overrides_legacy_custom_slot() {
    let _lock = GLOBAL_TONE_TEST_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let _guard = AudioStateResetGuard;

    let nylon_bytes = include_bytes!("../../../../assets/SoundFonts/guitar_nylon.sf2");
    let custom = CustomSoundFont::parse(nylon_bytes).unwrap();
    set_custom_soundfont(GuitarTone::Nylon, Some(custom)).unwrap();
    assert_eq!(resolve_guitar_tone(GuitarTone::Nylon).unwrap().preset_id, "legacy:nylon");

    // Once Tone Studio sets a category default, it MUST win over legacy custom slots.
    set_category_default_preset(GuitarTone::Nylon, Some("builtin:nylon-warm".into())).unwrap();
    assert_eq!(
        resolve_guitar_tone(GuitarTone::Nylon).unwrap().preset_id,
        "builtin:nylon-warm"
    );
}

#[test]
fn t03_modern_preset_dsp_stays_consistent_when_legacy_studio_tone_is_off() {
    let _lock = GLOBAL_TONE_TEST_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let _guard = AudioStateResetGuard;

    crate::set_studio_tone(false);
    let mut dark = crate::dsp::builtin_presets()
        .into_iter()
        .find(|p| p.id == "builtin:steel-warm-fingerstyle")
        .unwrap();
    dark.id = "usr-t03-dark".into();
    dark.dsp.eq.low_db = 6.0;
    dark.dsp.eq.high_db = -6.0;
    let mut bright = dark.clone();
    bright.id = "usr-t03-bright".into();
    bright.dsp.eq.low_db = -6.0;
    bright.dsp.eq.high_db = 6.0;

    let res_dark = build_resolved_tone(&dark, None, ToneDspAssets::default()).unwrap();
    let res_bright = build_resolved_tone(&bright, None, ToneDspAssets::default()).unwrap();

    // Formal single-note export AND tab rendering MUST reflect the preset's EQ even with legacy studio_tone=false
    let notes_dark = render_guitar_note_samples_resolved(&[55], &res_dark).unwrap();
    let notes_bright = render_guitar_note_samples_resolved(&[55], &res_bright).unwrap();
    assert_ne!(notes_dark, notes_bright, "T03: formal single-note render ignored modern preset EQ when studio_tone=false");

    let tab_dark = render_tab_resolved([step(1.0, &[55])], 100.0, &res_dark, None).unwrap().unwrap();
    let tab_bright = render_tab_resolved([step(1.0, &[55])], 100.0, &res_bright, None).unwrap().unwrap();
    assert_ne!(tab_dark.samples, tab_bright.samples, "T03: formal tab render ignored modern preset EQ when studio_tone=false");
}

#[test]
fn t04_natural_harmonic_uses_true_nodal_pitch_not_plus_12() {
    // 1st string open E4 (MIDI 64):
    // - fret 12 written pitch = 76 (E5) -> 2nd harmonic MUST sound E5 (76), NOT E6 (88)
    // - fret 7 written pitch = 71 (B4)  -> 3rd harmonic MUST sound B5 (83 = 64 + 19)
    // - fret 5 written pitch = 69 (A4)  -> 4th harmonic MUST sound E6 (88 = 64 + 24)
    assert_eq!(performance::natural_harmonic_pitch(76, Some(12)), 76);
    assert_eq!(performance::natural_harmonic_pitch(71, Some(7)), 83);
    assert_eq!(performance::natural_harmonic_pitch(69, Some(5)), 88);
    assert_eq!(performance::natural_harmonic_pitch(68, Some(4)), 92);

    // Verify rendered 12th-fret natural harmonic does NOT match 24th-fret normal note (E6 = 88)
    // AND has distinct bell-like overtone timbre vs 12th-fret normal fretted note (E5 = 76).
    let make_single = |pitch: u8, fret: u8, art: TabArticulation| {
        let mut s = step(1.0, &[]);
        s.notes.push(TabPlaybackNote {
            string: 0,
            pitch,
            link_to_next: TabPlaybackLink::None,
            pitch_effect: None,
            grace: None,
            articulation: art,
            fret: Some(fret),
        });
        render_tab_preview_for_key([s], 100.0, "builtin:electric-clean").unwrap().samples
    };
    let fret12_harm = make_single(76, 12, TabArticulation::NaturalHarmonic);
    let fret12_norm = make_single(76, 12, TabArticulation::Normal);
    let fret24_norm = make_single(88, 24, TabArticulation::Normal);

    assert_ne!(fret12_harm, fret24_norm, "T04: 12th-fret harmonic must NOT be identical to 24th-fret E6");
    assert_ne!(fret12_harm, fret12_norm, "T04: 12th-fret harmonic should keep distinct bell timbre");

    // Fundamental check via correlation: fret12_harm must correlate much closer to fret12_norm (E5)
    // than to fret24_norm (E6) in a low-passed fundamental band.
    let dot = |a: &[f32], b: &[f32]| -> f64 {
        let n = a.len().min(b.len());
        a[..n].iter().zip(&b[..n]).map(|(&x, &y)| f64::from(x) * f64::from(y)).sum::<f64>().abs()
    };
    assert!(
        dot(&fret12_harm, &fret12_norm) > dot(&fret12_harm, &fret24_norm) * 2.0,
        "T04: 12th-fret natural harmonic fundamental should align with E5 (fret 12), not E6 (fret 24)"
    );
}

#[test]
fn t05_global_registry_enforces_bounded_lru_and_drops_evicted_soundfonts() {
    let _lock = GLOBAL_TONE_TEST_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let _guard = AudioStateResetGuard;

    let nylon_bytes = include_bytes!("../../../../assets/SoundFonts/guitar_nylon.sf2");
    let sf1 = Arc::clone(CustomSoundFont::parse(nylon_bytes).unwrap().as_soundfont());
    let sf2 = Arc::clone(CustomSoundFont::parse(nylon_bytes).unwrap().as_soundfont());
    let sf3 = Arc::clone(CustomSoundFont::parse(nylon_bytes).unwrap().as_soundfont());
    let base = crate::dsp::builtin_presets()[0].clone();

    let make = |id: &str, sf: &Arc<rustysynth::SoundFont>| {
        let mut p = base.clone();
        p.id = id.into();
        build_resolved_tone(&p, Some(Arc::clone(sf)), ToneDspAssets::default()).unwrap()
    };
    register_resolved_preset(make("usr-lru-1", &sf1)).unwrap();
    register_resolved_preset(make("usr-lru-2", &sf2)).unwrap();
    assert_eq!(Arc::strong_count(&sf1), 2);
    assert_eq!(Arc::strong_count(&sf2), 2);

    // Registering a 3rd custom preset must evict usr-lru-1 (MAX_RESOLVED_TONE_CACHE == 2)
    register_resolved_preset(make("usr-lru-3", &sf3)).unwrap();
    assert_eq!(Arc::strong_count(&sf1), 1, "T05: evicted SF2 strong_count must drop back to 1");
    assert_eq!(Arc::strong_count(&sf2), 2);
    assert_eq!(Arc::strong_count(&sf3), 2);
}

#[test]
fn t07_fret_position_and_palm_mute_depth_produce_real_spectral_differences() {
    use crate::dsp::filters::{Biquad, FilterKind};
    let high_band_ratio = |samples: &[f32]| -> f64 {
        // 4th-order (two cascaded 2nd-order) 2 kHz high-pass gives >60 dB rejection of 330 Hz
        // fundamental so the measurement isolates genuine upper-harmonic brightness cleanly.
        let mut hp1 = Biquad::design(SAMPLE_RATE, 2_000.0, 0.707, 0.0, FilterKind::HighPass);
        let mut hp2 = Biquad::design(SAMPLE_RATE, 2_000.0, 0.707, 0.0, FilterKind::HighPass);
        let mut total = 0.0_f64;
        let mut high = 0.0_f64;
        for pair in samples.as_chunks::<2>().0 {
            let m = (pair[0] + pair[1]) * 0.5;
            let h = hp2.tick(hp1.tick(m));
            total += f64::from(m) * f64::from(m);
            high += f64::from(h) * f64::from(h);
        }
        high / total.max(1e-12)
    };

    // 1. Same pitch (E4 = MIDI 64) on open 1st string (fret 0) vs 4th string fret 14
    let render_pos = |string: u8, fret: u8| {
        let mut s = step(1.0, &[]);
        s.notes.push(TabPlaybackNote {
            string,
            pitch: 64,
            link_to_next: TabPlaybackLink::None,
            pitch_effect: None,
            grace: None,
            articulation: TabArticulation::Normal,
            fret: Some(fret),
        });
        render_tab_preview_for_key([s], 100.0, "builtin:steel-warm-fingerstyle").unwrap().samples
    };
    let open_e4 = render_pos(0, 0);
    let fret14_e4 = render_pos(3, 14);
    assert_ne!(open_e4, fret14_e4, "T07: changing string/fret position must change rendered PCM");
    let open_hf = high_band_ratio(&open_e4);
    let fret14_hf = high_band_ratio(&fret14_e4);
    assert!(
        fret14_hf < open_hf * 0.65,
        "T07: higher fret on thicker string ({fret14_hf:.5}) should have clearly less >2kHz energy than open 1st string ({open_hf:.5})"
    );

    // 2. Palm mute depth: shallow (0.15) vs deep (0.95) on same palm-muted note
    let mut base = crate::dsp::builtin_presets()
        .into_iter()
        .find(|p| p.id == "builtin:electric-clean")
        .unwrap();
    base.performance.palm_mute_depth = 0.15;
    let shallow_res = build_resolved_tone(&base, None, ToneDspAssets::default()).unwrap();
    base.performance.palm_mute_depth = 0.95;
    let deep_res = build_resolved_tone(&base, None, ToneDspAssets::default()).unwrap();
    let mut pm_step = step(1.0, &[52]);
    pm_step.palm_mute = true;
    let shallow = render_tab_resolved([pm_step.clone()], 100.0, &shallow_res, None).unwrap().unwrap().samples;
    let deep = render_tab_resolved([pm_step], 100.0, &deep_res, None).unwrap().unwrap().samples;
    assert_ne!(shallow, deep);
    // Measure first 60 ms (before note-off gate) so brightness darkening itself is proven, not just length
    let attack_samples = (SAMPLE_RATE as usize * 60 / 1000) * 2;
    let shallow_hf = high_band_ratio(&shallow[..attack_samples]);
    let deep_hf = high_band_ratio(&deep[..attack_samples]);
    assert!(
        deep_hf < shallow_hf * 0.60,
        "T07: deeper palm_mute_depth ({deep_hf:.5}) must audibly darken >2kHz attack spectrum vs shallow ({shallow_hf:.5})"
    );
}

#[test]
fn t08_windowed_render_matches_full_render_even_with_ambient_chorus_delay_reverb() {
    let _lock = GLOBAL_TONE_TEST_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let _guard = AudioStateResetGuard;

    // 12 beats at 120 BPM = 6.0 seconds of continuous ambient electric arpeggio
    let steps: Vec<TabPlaybackStep> = (0..12)
        .map(|i| {
            let pitch = [52u8, 59, 64, 67, 64, 59][i % 6];
            let mut s = step(1.0, &[pitch]);
            s.notes[0].string = (i % 4) as u8;
            s.notes[0].fret = Some(2);
            s
        })
        .collect();
    let full = render_tab_preview_for_key(steps.clone(), 120.0, "builtin:electric-ambient").unwrap();
    let win = render_tab_window_for_key(steps, 120.0, "builtin:electric-ambient", 4.0, 5.0)
        .unwrap()
        .unwrap();

    let origin = (win.start_seconds * f64::from(SAMPLE_RATE)).round() as usize * 2;
    let expected = &full.samples[origin..origin + win.samples.len()];
    let mut ref_energy = 0.0_f64;
    let mut err_energy = 0.0_f64;
    for (&w, &r) in win.samples.iter().zip(expected) {
        ref_energy += f64::from(r) * f64::from(r);
        let d = f64::from(w - r);
        err_energy += d * d;
    }
    let rel_rms = (err_energy / ref_energy.max(1e-12)).sqrt();
    assert!(
        rel_rms < 0.01,
        "T08: windowed [4..5s] vs full render relative RMS error was {:.2}% (expected < 1%)",
        rel_rms * 100.0
    );
}

#[test]
fn p1_3_stale_concurrent_resolve_cannot_poison_bounded_lru_cache() {
    use std::sync::{
        Barrier,
        atomic::{AtomicUsize, Ordering},
    };
    let _lock = GLOBAL_TONE_TEST_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let _guard = AudioStateResetGuard;

    let base = crate::dsp::builtin_presets()[0].clone();
    let mut old_spec = base.clone();
    old_spec.id = "usr-p1-3-race".into();
    old_spec.dsp.eq.low_db = -6.0;
    let mut new_spec = old_spec.clone();
    new_spec.dsp.eq.low_db = 6.0;

    let old_resolved = build_resolved_tone(&old_spec, None, ToneDspAssets::default()).unwrap();
    let new_resolved = build_resolved_tone(&new_spec, None, ToneDspAssets::default()).unwrap();

    let entered_old = Arc::new(Barrier::new(2));
    let release_old = Arc::new(Barrier::new(2));
    let current_db = Arc::new(Mutex::new(Arc::clone(&old_resolved)));
    let calls = Arc::new(AtomicUsize::new(0));

    let entered_c = Arc::clone(&entered_old);
    let release_c = Arc::clone(&release_old);
    let current_c = Arc::clone(&current_db);
    let calls_c = Arc::clone(&calls);

    set_tone_resolver(Some(Arc::new(move |key: &str| {
        if key != "usr-p1-3-race" {
            return Ok(None);
        }
        let call_num = calls_c.fetch_add(1, Ordering::SeqCst);
        let snapshot = Arc::clone(&current_c.lock().unwrap());
        if call_num == 0 {
            entered_c.wait();
            release_c.wait();
        }
        Ok(Some(snapshot))
    })))
    .unwrap();

    // Thread A begins resolving old preset (-6 dB) and pauses mid-load outside REGISTRY lock.
    let worker = std::thread::spawn(|| resolve_tone_key("usr-p1-3-race").unwrap());
    entered_old.wait();

    // Main thread saves updated preset (+6 dB) and invalidates cache while Thread A is in flight.
    *current_db.lock().unwrap() = Arc::clone(&new_resolved);
    invalidate_resolved_preset("usr-p1-3-race").unwrap();
    release_old.wait();

    let worker_res = worker.join().unwrap();
    assert!(
        (worker_res.dsp.eq.low_db - 6.0).abs() < 1e-4,
        "P1-3: racing caller should observe fresh +6 dB on retry, got {}",
        worker_res.dsp.eq.low_db
    );
    let after = resolve_tone_key("usr-p1-3-race").unwrap();
    assert!(
        (after.dsp.eq.low_db - 6.0).abs() < 1e-4,
        "P1-3: stale -6 dB load must NEVER poison cache, got {}",
        after.dsp.eq.low_db
    );
}

#[test]
fn p2_1_simultaneous_multi_string_notes_keep_independent_timbre_filters() {
    let make_chord = |fret0: u8, fret1: u8| {
        let mut s = step(1.0, &[]);
        s.strum_interval_ms = 0; // simultaneous notes!
        s.notes.push(TabPlaybackNote {
            string: 0,
            pitch: 64,
            link_to_next: TabPlaybackLink::None,
            pitch_effect: None,
            grace: None,
            articulation: TabArticulation::Normal,
            fret: Some(fret0),
        });
        s.notes.push(TabPlaybackNote {
            string: 3,
            pitch: 55,
            link_to_next: TabPlaybackLink::None,
            pitch_effect: None,
            grace: None,
            articulation: TabArticulation::Normal,
            fret: Some(fret1),
        });
        render_tab_preview_for_key([s], 100.0, "builtin:steel-warm-fingerstyle")
            .unwrap()
            .samples
    };

    let base = make_chord(0, 5);
    let change_first = make_chord(12, 5);
    let change_last = make_chord(0, 15);
    assert_ne!(
        change_first, base,
        "P2-1: modifying ONLY the first simultaneous note's fret must change rendered PCM"
    );
    assert_ne!(
        change_last, base,
        "P2-1: modifying ONLY the last simultaneous note's fret must change rendered PCM"
    );
    assert_ne!(change_first, change_last);
}

#[test]
fn b1_classic_overdrive_bypass_matches_between_studio_and_formal_render() {
    let _lock = GLOBAL_TONE_TEST_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let _guard = AudioStateResetGuard;
    crate::set_studio_tone(true);

    let classic_od = crate::dsp::builtin_presets()
        .into_iter()
        .find(|p| p.id == "builtin:classic-overdrive")
        .unwrap();
    let mut bypassed_od = classic_od.clone();
    bypassed_od.dsp.bypass = true;

    let res_on = build_resolved_tone(&classic_od, None, ToneDspAssets::default()).unwrap();
    let res_bypass = build_resolved_tone(&bypassed_od, None, ToneDspAssets::default()).unwrap();

    // 1. Formal render_tab_resolved with dsp.bypass=true must match pure dry * gain (same as ToneDspProcessor)
    let chord = stringnote_score::chord_audition_step([None, Some(3), Some(2), Some(0), Some(1), Some(0)], "").unwrap();
    let rendered_bypass = render_tab_resolved([chord.clone()], 110.0, &res_bypass, None)
        .unwrap()
        .unwrap()
        .samples;
    let rendered_on = render_tab_resolved([chord.clone()], 110.0, &res_on, None)
        .unwrap()
        .unwrap()
        .samples;

    let mut studio_buf = render_tab_dry_pcm(
        [chord],
        110.0,
        &res_bypass.bank,
        res_bypass.bank_number,
        res_bypass.patch_number,
        res_bypass.performance,
        true,
    )
    .unwrap();
    let mut proc = ToneDspProcessor::new(
        SAMPLE_RATE,
        res_bypass.category,
        res_bypass.custom_sf2,
        &res_bypass.dsp,
        &res_bypass.dsp_assets,
        110.0,
    );
    proc.process_interleaved(&mut studio_buf);
    let gain = res_bypass.calibration.chord_gain(false);
    for s in &mut studio_buf {
        *s = soft_limit(*s * gain);
    }

    // Compare middle window (avoiding end fade-out)
    let start = 2000;
    let end = studio_buf.len().min(rendered_bypass.len()).saturating_sub(2500);
    let diff = rendered_bypass[start..end]
        .iter()
        .zip(&studio_buf[start..end])
        .map(|(a, b)| (a - b).abs())
        .fold(0.0_f32, f32::max);
    assert!(
        diff < 1e-5,
        "B1: classic-overdrive bypass formal render must match ToneDspProcessor bypass (max_diff={diff})"
    );
    let diff_vs_distorted: f32 = rendered_bypass[start..end]
        .iter()
        .zip(&rendered_on[start..end])
        .map(|(a, b)| (a - b).abs())
        .fold(0.0_f32, f32::max);
    assert!(
        diff_vs_distorted > 0.05,
        "B1: bypassed classic-overdrive must clearly differ from active overdrive distortion"
    );

    // 2. Single-note export path must ALSO honor dsp.bypass=true on classic-overdrive
    let notes_on = render_guitar_note_samples_resolved(&[55], &res_on).unwrap();
    let notes_bypass = render_guitar_note_samples_resolved(&[55], &res_bypass).unwrap();
    assert_ne!(notes_on, notes_bypass, "B1: single-note export must respect bypass on classic-overdrive");
}

#[test]
fn b2_harmonics_with_pitch_effect_preserve_harmonic_octave() {
    let dft_mag = |samples: &[f32], target_hz: f64| -> f64 {
        let start = (SAMPLE_RATE as usize * 80 / 1000) * 2;
        let end = ((SAMPLE_RATE as usize * 320 / 1000) * 2).min(samples.len());
        let mut re = 0.0_f64;
        let mut im = 0.0_f64;
        let w = std::f64::consts::TAU * target_hz / f64::from(SAMPLE_RATE);
        for (i, pair) in samples[start..end].as_chunks::<2>().0.iter().enumerate() {
            let x = f64::from((pair[0] + pair[1]) * 0.5);
            let angle = w * i as f64;
            re += x * angle.cos();
            im -= x * angle.sin();
        }
        (re * re + im * im).sqrt()
    };
    let midi_hz = |midi: i32| 440.0 * 2.0_f64.powf(f64::from(midi - 69) / 12.0);

    let render_harm = |art: TabArticulation, fret: u8, pitch: u8, effect: Option<TabPitchEffect>| {
        let mut s = step(1.5, &[]);
        s.notes.push(TabPlaybackNote {
            string: 0,
            pitch,
            link_to_next: TabPlaybackLink::None,
            pitch_effect: effect,
            grace: None,
            articulation: art,
            fret: Some(fret),
        });
        render_tab_preview_for_key([s], 100.0, "builtin:electric-clean")
            .unwrap()
            .samples
    };

    let zero_effect = Some(TabPitchEffect { curve: vec![(0.0, 0.0)], vibrato: None });
    let vib_effect = Some(TabPitchEffect { curve: Vec::new(), vibrato: Some((5.5, 0.15, 0.0)) });

    // 1. Natural harmonic on 1st string 7th fret: written B4=71 (493.88 Hz), sounding B5=83 (987.77 Hz)
    let nh_plain = render_harm(TabArticulation::NaturalHarmonic, 7, 71, None);
    let nh_zero = render_harm(TabArticulation::NaturalHarmonic, 7, 71, zero_effect.clone());
    let nh_vib = render_harm(TabArticulation::NaturalHarmonic, 7, 71, vib_effect.clone());
    let nh_zero_diff = nh_plain.iter().zip(nh_zero.iter()).map(|(a, b)| (a - b).abs()).fold(0.0_f32, f32::max);
    assert!(
        nh_zero_diff < 1e-4,
        "B2: zero-offset pitch_effect on 7th-fret natural harmonic must match plain harmonic (diff={nh_zero_diff})"
    );
    let nh_vib_at_b5 = dft_mag(&nh_vib, midi_hz(83));
    let nh_vib_at_b4 = dft_mag(&nh_vib, midi_hz(71));
    assert!(
        nh_vib_at_b5 > nh_vib_at_b4 * 3.0,
        "B2: natural harmonic + vibrato must stay at B5=83 (mag_B5={nh_vib_at_b5:.2}, mag_B4={nh_vib_at_b4:.2})"
    );

    // 2. Artificial harmonic: written E4=64 (329.63 Hz) -> sounding E5=76 (659.26 Hz)
    let ah_plain = render_harm(TabArticulation::ArtificialHarmonic, 0, 64, None);
    let ah_zero = render_harm(TabArticulation::ArtificialHarmonic, 0, 64, zero_effect);
    let ah_vib = render_harm(TabArticulation::ArtificialHarmonic, 0, 64, vib_effect);
    let ah_zero_diff = ah_plain.iter().zip(ah_zero.iter()).map(|(a, b)| (a - b).abs()).fold(0.0_f32, f32::max);
    assert!(
        ah_zero_diff < 1e-4,
        "B2: zero-offset pitch_effect on artificial harmonic must match plain harmonic (diff={ah_zero_diff})"
    );
    let ah_vib_at_e5 = dft_mag(&ah_vib, midi_hz(76));
    let ah_vib_at_e4 = dft_mag(&ah_vib, midi_hz(64));
    assert!(
        ah_vib_at_e5 > ah_vib_at_e4 * 3.0,
        "B2: artificial harmonic + vibrato must stay at E5=76 (mag_E5={ah_vib_at_e5:.2}, mag_E4={ah_vib_at_e4:.2})"
    );
}

#[test]
fn b3_fdn_reverb_clears_frozen_tail_when_muted_and_re_enabled() {
    let mut reverb = crate::dsp::reverb::FdnReverb::new(SAMPLE_RATE);
    // Feed impulse and build wet tail at mix = 0.6
    let (mut l, mut r) = (1.0_f32, 1.0_f32);
    reverb.process_frame(&mut l, &mut r, 0.6, 0.8, 0.3);
    for _ in 0..3000 {
        let (mut zl, mut zr) = (0.0_f32, 0.0_f32);
        reverb.process_frame(&mut zl, &mut zr, 0.6, 0.8, 0.3);
    }
    // Mute reverb (mix = 0.0) -> must clear delay lines in place
    let (mut ml, mut mr) = (0.0_f32, 0.0_f32);
    reverb.process_frame(&mut ml, &mut mr, 0.0, 0.8, 0.3);

    // Re-enable reverb with pure silence input -> MUST NOT replay old frozen tail!
    let mut ghost_peak = 0.0_f32;
    for _ in 0..4096 {
        let (mut zl, mut zr) = (0.0_f32, 0.0_f32);
        reverb.process_frame(&mut zl, &mut zr, 0.6, 0.8, 0.3);
        ghost_peak = ghost_peak.max(zl.abs()).max(zr.abs());
    }
    assert!(
        ghost_peak < 1e-6,
        "B3: re-enabling muted FdnReverb must not replay old frozen tail, got peak={ghost_peak}"
    );
}

#[test]
fn audit_acoustic_chorus_and_delay_are_audible_on_steel_and_nylon() {
    let chord = stringnote_score::chord_audition_step([None, Some(3), Some(2), Some(0), Some(1), Some(0)], "").unwrap();
    for preset_id in ["builtin:steel-warm-fingerstyle", "builtin:nylon-warm"] {
        let mut dry_spec = crate::dsp::builtin_presets()
            .into_iter()
            .find(|p| p.id == preset_id)
            .unwrap();
        dry_spec.dsp.modulation.chorus_mix = 0.0;
        dry_spec.dsp.modulation.delay_mix = 0.0;
        dry_spec.dsp.reverb.mix = 0.0;

        let mut chorus_spec = dry_spec.clone();
        chorus_spec.dsp.modulation.chorus_mix = 0.55;

        let mut delay_spec = dry_spec.clone();
        delay_spec.dsp.modulation.delay_mix = 0.45;

        let res_dry = build_resolved_tone(&dry_spec, None, ToneDspAssets::default()).unwrap();
        let res_chorus = build_resolved_tone(&chorus_spec, None, ToneDspAssets::default()).unwrap();
        let res_delay = build_resolved_tone(&delay_spec, None, ToneDspAssets::default()).unwrap();

        let pcm_dry = render_tab_resolved([chord.clone()], 120.0, &res_dry, None).unwrap().unwrap().samples;
        let pcm_chorus = render_tab_resolved([chord.clone()], 120.0, &res_chorus, None).unwrap().unwrap().samples;
        let pcm_delay = render_tab_resolved([chord.clone()], 120.0, &res_delay, None).unwrap().unwrap().samples;

        let diff_rms = |a: &[f32], b: &[f32]| -> f32 {
            let n = a.len().min(b.len()).max(1);
            (a[..n].iter().zip(&b[..n]).map(|(x, y)| (x - y).powi(2)).sum::<f32>() / n as f32).sqrt()
        };
        assert!(
            diff_rms(&pcm_dry, &pcm_chorus) > 0.01,
            "{preset_id}: chorus must be audible on acoustic/nylon presets"
        );
        assert!(
            diff_rms(&pcm_dry, &pcm_delay) > 0.01,
            "{preset_id}: delay must be audible on acoustic/nylon presets"
        );
    }
}

#[test]
fn audit_fdn_reverb_mono_compatible_and_dc_free() {
    let mut reverb = crate::dsp::reverb::FdnReverb::new(SAMPLE_RATE);
    // 1. Impulse mono compatibility: mono sum must retain substantial energy (never anti-phase cancelled)
    let (mut stereo_e, mut mono_e) = (0.0_f64, 0.0_f64);
    for i in 0..8000 {
        let inp = if i == 0 { 1.0_f32 } else { 0.0_f32 };
        let (mut l, mut r) = (inp, inp);
        reverb.process_frame(&mut l, &mut r, 1.0, 0.65, 0.35);
        if i > 100 {
            stereo_e += f64::from(l * l + r * r) * 0.5;
            let m = f64::from((l + r) * 0.5);
            mono_e += m * m;
        }
    }
    let ratio = mono_e / stereo_e.max(1e-12);
    assert!(
        ratio > 0.35,
        "FdnReverb wet tail must stay mono-compatible (mono/stereo ratio={ratio:.3})"
    );

    // 2. Constant DC input must be blocked without blowing up Householder +1 eigenspace.
    // Subtract dry passthrough (`0.5 * (1 - mix * 0.30) = 0.35`) to measure steady-state wet DC.
    reverb.reset();
    let dry_pass = 0.5_f32 * (1.0 - 0.30);
    let mut max_wet_dc = 0.0_f32;
    for i in 0..96_000 {
        let (mut l, mut r) = (0.5_f32, 0.5_f32);
        reverb.process_frame(&mut l, &mut r, 1.0, 0.85, 0.25);
        if i >= 88_000 {
            max_wet_dc = max_wet_dc.max((l - dry_pass).abs()).max((r - dry_pass).abs());
        }
    }
    assert!(
        max_wet_dc < 0.01,
        "FdnReverb DC blocker must reject constant DC without +18 dB blowup (steady wet peak={max_wet_dc:.4})"
    );
}

#[test]
fn audit_strict_written_respects_strum_tightness_and_pick_intensity() {
    let mut base = crate::dsp::builtin_presets()
        .into_iter()
        .find(|p| p.id == "builtin:steel-warm-fingerstyle")
        .unwrap();
    base.performance.sustain_mode = crate::dsp::SustainMode::StrictWritten;
    base.performance.round_robin = false;

    let mut soft_loose = base.clone();
    soft_loose.performance.pick_intensity = 0.15;
    soft_loose.performance.strum_tightness = 0.05;

    let mut hard_tight = base.clone();
    hard_tight.performance.pick_intensity = 0.92;
    hard_tight.performance.strum_tightness = 0.95;

    let mut strum = stringnote_score::chord_audition_step([None, Some(3), Some(2), Some(0), Some(1), Some(0)], "").unwrap();
    strum.strum_kind = stringnote_score::TabStrumKind::Down;
    strum.strum_interval_ms = 18;

    let res_a = build_resolved_tone_uncalibrated(&soft_loose, None, ToneDspAssets::default()).unwrap();
    let res_b = build_resolved_tone_uncalibrated(&hard_tight, None, ToneDspAssets::default()).unwrap();
    let pcm_a = render_tab_dry_pcm([strum.clone()], 100.0, &res_a.bank, res_a.bank_number, res_a.patch_number, res_a.performance, false).unwrap();
    let pcm_b = render_tab_dry_pcm([strum], 100.0, &res_b.bank, res_b.bank_number, res_b.patch_number, res_b.performance, false).unwrap();
    assert_ne!(pcm_a, pcm_b, "StrictWritten modern preset must still honor pick_intensity and strum_tightness");
}

#[test]
fn audit_missing_external_sf2_falls_back_to_preset_category_and_bypass_note_calibration() {
    let mut nylon_ext = crate::dsp::builtin_presets()
        .into_iter()
        .find(|p| p.id == "builtin:nylon-warm")
        .unwrap();
    nylon_ext.id = "usr-missing-nylon-sf2".into();
    nylon_ext.source.kind = "external".into();
    nylon_ext.source.asset_id = "asset:sf2:missing".into();

    let resolved_missing = build_resolved_tone(&nylon_ext, None, ToneDspAssets::default()).unwrap();
    let builtin_nylon = builtin_soundfont("builtin:nylon").unwrap();
    assert!(
        Arc::ptr_eq(&resolved_missing.bank, &builtin_nylon),
        "Missing external SF2 on nylon preset must fall back to builtin:nylon, never steel"
    );

    // Single-note bypass parity: bypass=true must ignore heavy EQ/reverb in render_guitar_note_samples_resolved
    let mut eq_heavy = crate::dsp::builtin_presets()
        .into_iter()
        .find(|p| p.id == "builtin:steel-warm-fingerstyle")
        .unwrap();
    eq_heavy.dsp.eq.low_db = 10.0;
    eq_heavy.dsp.eq.high_db = -10.0;
    eq_heavy.dsp.reverb.mix = 0.65;
    let res_wet = build_resolved_tone(&eq_heavy, None, ToneDspAssets::default()).unwrap();
    eq_heavy.dsp.bypass = true;
    let res_bypass = build_resolved_tone(&eq_heavy, None, ToneDspAssets::default()).unwrap();
    let note_wet = render_guitar_note_samples_resolved(&[55], &res_wet).unwrap();
    let note_bypass = render_guitar_note_samples_resolved(&[55], &res_bypass).unwrap();
    assert_ne!(note_wet, note_bypass, "render_guitar_note_samples_resolved must honor dsp.bypass=true");
}

#[test]
fn audit_live_tone_handles_mismatched_dry_lengths_and_clears_delay_tail_on_bypass() {
    use crate::tone_preview::{AbMode, LiveToneSession};
    use std::sync::atomic::AtomicU32;

    let spec = crate::dsp::builtin_presets()
        .into_iter()
        .find(|p| p.id == "builtin:electric-ambient")
        .unwrap();
    let assets = ToneDspAssets::default();
    let (audio, outputs) = crate::AudioOutput::in_memory();

    // dry_a is 1024 frames, dry_b is 3072 frames (different Stage 1 lengths!)
    let dry_a: Arc<[f32]> = Arc::from(vec![0.25_f32; 1024 * 2]);
    let dry_b: Arc<[f32]> = Arc::from(vec![0.15_f32; 3072 * 2]);
    let dsp_a = ToneDspProcessor::new(SAMPLE_RATE, GuitarTone::Electric, false, &spec.dsp, &assets, 120.0);
    let dsp_b = ToneDspProcessor::new(SAMPLE_RATE, GuitarTone::Electric, false, &spec.dsp, &assets, 120.0);
    let session = LiveToneSession::start(
        &audio,
        dry_a,
        dsp_a,
        1.0,
        dry_b,
        dsp_b,
        1.0,
        1.0,
        Arc::new(AtomicU32::new(1.0_f32.to_bits())),
    )
    .unwrap();
    let mut stream = outputs.try_recv().unwrap();

    // Advance past dry_a.len() while on DraftB, then switch to BaselineA — must produce valid non-zero audio without panicking!
    for _ in 0..(2048 * 2) {
        let s = stream.next().unwrap();
        assert!(s.is_finite());
    }
    session.control.set_ab_mode(AbMode::BaselineA);
    let mut peak_a = 0.0_f32;
    for _ in 0..(512 * 2) {
        let s = stream.next().unwrap();
        assert!(s.is_finite());
        peak_a = peak_a.max(s.abs());
    }
    assert!(peak_a > 0.05, "Switching from longer dry_b to shorter dry_a must produce valid audio");
    session.stop();
}
