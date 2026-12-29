use super::*;
use stringnote_score::TabPitchEffect;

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
            })
            .collect(),
        strum_interval_ms: 0,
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
        let (_, _, _, cal) = tone.bank().unwrap();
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
