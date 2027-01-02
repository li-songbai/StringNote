use super::store::ToneStore;
use std::sync::Arc;
use stringnote_audio::{
    ResolvedTone, ToneDspProcessor, TonePresetSpec, match_chord_loudness_gain, render_tab_dry_pcm,
};
use stringnote_score::{
    TabArticulation, TabPitchEffect, TabPlaybackLink, TabPlaybackNote, TabPlaybackStep, TabStrike,
    TabStrumKind,
};

pub(crate) type DryAndRefPcm = (Arc<[f32]>, Arc<[f32]>);

pub(crate) fn render_dry_and_ref(
    steps: &[TabPlaybackStep],
    bpm: f64,
    res: &ResolvedTone,
) -> Result<DryAndRefPcm, String> {
    let mut dry_vec = render_tab_dry_pcm(
        steps.iter().cloned(), bpm, &res.bank, res.bank_number, res.patch_number,
        res.performance, res.dsp.legacy_classic,
    )?;
    // 5 ms loop-seam fade-out so looping sustained notes never click at the wrap boundary.
    let fade_frames = (dry_vec.len() / 2).min(240);
    if fade_frames > 0 {
        let start = dry_vec.len() / 2 - fade_frames;
        for f in 0..fade_frames {
            let g = 1.0 - (f as f32 + 1.0) / fade_frames as f32;
            dry_vec[(start + f) * 2] *= g;
            dry_vec[(start + f) * 2 + 1] *= g;
        }
    }
    let chord = stringnote_score::chord_audition_step([None, Some(3), Some(2), Some(0), Some(1), Some(0)], "")?;
    let mut ref_pcm = render_tab_dry_pcm(
        [chord], 120.0, &res.bank, res.bank_number, res.patch_number,
        res.performance, res.dsp.legacy_classic,
    )?;
    ref_pcm.truncate(((48_000 * 55) / 100) * 2);
    Ok((Arc::from(dry_vec), Arc::from(ref_pcm)))
}

pub(crate) fn measure_equal_loudness_gain(
    ref_dry: &[f32],
    spec: &TonePresetSpec,
    store: &ToneStore,
    custom_sf2: bool,
) -> f32 {
    let mut probe = ref_dry.to_vec();
    let assets = store.resolve_dsp_assets(&spec.dsp);
    let mut proc = ToneDspProcessor::new(48_000, spec.category_tone(), custom_sf2, &spec.dsp, &assets, 120.0);
    proc.process_interleaved(&mut probe);
    match_chord_loudness_gain(&probe)
}

fn make_note(string: u8, pitch: u8, fret: Option<u8>) -> TabPlaybackNote {
    TabPlaybackNote {
        string,
        pitch,
        link_to_next: TabPlaybackLink::None,
        pitch_effect: None,
        grace: None,
        articulation: TabArticulation::Normal,
        fret,
    }
}

fn make_step(beats: f64, notes: Vec<TabPlaybackNote>) -> TabPlaybackStep {
    TabPlaybackStep {
        bar: 0,
        visit: 0,
        columns: (0.0, 1.0),
        quarter_beats: beats,
        notes,
        strum_interval_ms: 0,
        strum_kind: TabStrumKind::None,
        accent: false,
        palm_mute: false,
        let_ring: false,
        is_rest: false,
        strike: TabStrike::None,
        dead_strings: 0,
    }
}

/// Built-in 4 guitar audition phrases when no TAB bars are selected.
pub fn template_steps(template: &str) -> (Vec<TabPlaybackStep>, f64) {
    match template {
        "strum" => {
            let chord = |frets: [Option<u8>; 6], beats: f64, kind: TabStrumKind, accent: bool| {
                let mut step = stringnote_score::chord_audition_step(frets, "").unwrap();
                step.quarter_beats = beats;
                step.strum_kind = kind;
                step.strum_interval_ms = if kind == TabStrumKind::Up { 10 } else { 14 };
                if kind == TabStrumKind::Up {
                    step.notes.reverse();
                    step.notes.truncate(4);
                }
                step.accent = accent;
                step.let_ring = false;
                step
            };
            let c = [None, Some(3), Some(2), Some(0), Some(1), Some(0)];
            let g = [Some(3), Some(2), Some(0), Some(0), Some(0), Some(3)];
            let am = [None, Some(0), Some(2), Some(2), Some(1), Some(0)];
            let steps = vec![
                chord(c, 1.0, TabStrumKind::Down, true),
                chord(c, 0.5, TabStrumKind::Down, false),
                chord(c, 0.5, TabStrumKind::Up, false),
                chord(g, 1.0, TabStrumKind::Down, true),
                chord(g, 0.5, TabStrumKind::Down, false),
                chord(g, 0.5, TabStrumKind::Up, false),
                chord(am, 1.0, TabStrumKind::Down, true),
                chord(am, 0.5, TabStrumKind::Up, false),
            ];
            (steps, 104.0)
        }
        "alternate" => {
            let seq = [
                (2, 60, Some(1), true),
                (2, 60, Some(1), false),
                (2, 60, Some(1), false),
                (2, 60, Some(1), false),
                (1, 64, Some(0), true),
                (1, 64, Some(0), false),
                (1, 67, Some(3), true),
                (1, 64, Some(0), false),
            ];
            let steps = seq
                .into_iter()
                .map(|(s, p, f, acc)| {
                    let mut st = make_step(0.5, vec![make_note(s, p, f)]);
                    st.accent = acc;
                    st
                })
                .collect();
            (steps, 116.0)
        }
        "mute_bend" => {
            let mut s1 = make_step(0.5, vec![make_note(5, 40, Some(0)), make_note(4, 47, Some(2))]);
            s1.palm_mute = true;
            let mut s2 = s1.clone();
            s2.accent = true;
            let mut s3 = make_step(0.5, vec![make_note(5, 43, Some(3)), make_note(4, 50, Some(5))]);
            s3.palm_mute = true;
            let mut bend_note = make_note(2, 62, Some(7));
            bend_note.pitch_effect = Some(TabPitchEffect {
                curve: vec![(0.0, 0.0), (0.28, 2.0), (0.75, 2.0), (1.0, 0.0)],
                vibrato: Some((5.5, 0.25, 0.35)),
            });
            let s4 = make_step(2.0, vec![bend_note]);
            (vec![s1.clone(), s2, s1, s3, s4], 108.0)
        }
        _ => {
            let pattern = [
                (4, 48, Some(3), true),
                (2, 55, Some(0), false),
                (1, 60, Some(1), false),
                (2, 55, Some(0), false),
                (0, 64, Some(0), true),
                (2, 55, Some(0), false),
                (1, 60, Some(1), false),
                (2, 55, Some(0), false),
                (4, 45, Some(0), true),
                (2, 57, Some(2), false),
                (1, 60, Some(1), false),
                (2, 57, Some(2), false),
                (0, 64, Some(0), true),
                (2, 57, Some(2), false),
                (1, 60, Some(1), false),
                (2, 57, Some(2), false),
            ];
            let steps = pattern
                .into_iter()
                .map(|(s, p, f, acc)| {
                    let mut st = make_step(0.5, vec![make_note(s, p, f)]);
                    st.accent = acc;
                    st
                })
                .collect();
            (steps, 92.0)
        }
    }
}
