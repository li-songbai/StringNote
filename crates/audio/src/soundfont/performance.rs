use super::voice::StringVoice;
use crate::dsp::{PerformanceSpec, SustainMode};
use stringnote_score::{TabArticulation, TabPlaybackLink, TabPlaybackNote, TabPlaybackStep, TabStrumKind};

#[derive(Default)]
pub(super) struct PerformanceTracker {
    event_counter: usize,
    last_pitch_by_string: [Option<(i32, u8)>; 6],
}

impl PerformanceTracker {
    pub(super) fn next_event(&mut self) -> usize {
        let id = self.event_counter;
        self.event_counter = self.event_counter.wrapping_add(1);
        id
    }

    pub(super) fn track_string_pitch(&mut self, string: usize, pitch: i32) -> u8 {
        if string >= 6 {
            return 0;
        }
        let streak = match self.last_pitch_by_string[string] {
            Some((prev, count)) if prev == pitch => count.saturating_add(1),
            _ => 0,
        };
        self.last_pitch_by_string[string] = Some((pitch, streak));
        streak
    }
}

pub(super) fn should_release_before_step(
    voice: StringVoice,
    string: usize,
    step: &TabPlaybackStep,
    step_start_frame: usize,
    bpm: f64,
    sample_rate: usize,
    perf: PerformanceSpec,
) -> Option<bool> {
    let hard_stop = step.is_rest
        || step.strike == stringnote_score::TabStrike::Mute
        || step.dead_strings & (1 << string) != 0;
    if hard_stop {
        return Some(true);
    }
    if voice.link != TabPlaybackLink::None {
        return None;
    }
    if voice.damped {
        return Some(true);
    }
    match perf.sustain_mode {
        SustainMode::StrictWritten => (!voice.let_ring).then_some(false),
        SustainMode::NaturalRing => {
            if voice.let_ring {
                return None;
            }
            // A full chord strum cleanly replaces older ringing harmony to avoid chord mud.
            let is_chord_strum = step.notes.len() >= 4
                && (step.strum_interval_ms > 0
                    || matches!(step.strum_kind, TabStrumKind::Down | TabStrumKind::Up));
            if is_chord_strum {
                return Some(false);
            }
            // Let cross-string fingerstyle/arpeggio voices ring up to ~6 beats naturally.
            let max_ring_frames = ((6.0 * 60.0 / bpm.max(24.0)) * sample_rate as f64) as usize;
            if step_start_frame.saturating_sub(voice.started_frame) >= max_ring_frames {
                return Some(false);
            }
            None
        }
    }
}

pub(super) fn effective_strum_interval_frames(
    step: &TabPlaybackStep,
    bpm: f64,
    gate: usize,
    sample_rate: usize,
    perf: PerformanceSpec,
    legacy_classic: bool,
) -> usize {
    let raw_ms = if step.strum_interval_ms > 0 {
        f64::from(step.strum_interval_ms)
    } else {
        match step.strum_kind {
            TabStrumKind::Down => 14.0,
            TabStrumKind::Up => 10.0,
            TabStrumKind::Arpeggio => 26.0,
            TabStrumKind::None => 0.0,
        }
    };
    if raw_ms <= 0.0 {
        return 0;
    }
    let tempo_scale = if legacy_classic {
        1.0
    } else {
        (120.0 / bpm.clamp(40.0, 220.0)).clamp(0.72, 1.35)
            * f64::from(1.45 - perf.strum_tightness.clamp(0.0, 1.0) * 0.80)
    };
    let frames = ((raw_ms * tempo_scale * sample_rate as f64) / 1000.0).round() as usize;
    frames.min(gate / step.notes.len().max(1))
}

pub(super) fn compute_note_velocity(
    step: &TabPlaybackStep,
    note: &TabPlaybackNote,
    note_index: usize,
    total_notes: usize,
    event_id: usize,
    perf: PerformanceSpec,
    legacy_classic: bool,
) -> i32 {
    if legacy_classic {
        let base = if step.accent { 114 } else { 90 };
        let vel = if step.strum_interval_ms == 0 {
            base
        } else {
            base - note_index as i32 * 2
        };
        return vel.clamp(1, 120);
    }

    // Center velocity maps pick_intensity [0..1] cleanly across 1-76 (soft) and 77-100 (medium) layers.
    let base_normal = 56.0 + f64::from(perf.pick_intensity) * 40.0;
    let mut vel = if step.accent {
        base_normal + 14.0 + f64::from(perf.velocity_spread) * 10.0
    } else {
        base_normal
    };

    // Differentiate up-strum (lighter treble brush) vs down-strum (grounded bass + crisp top).
    let frac = if total_notes > 1 {
        note_index as f64 / (total_notes - 1) as f64
    } else {
        0.0
    };
    match step.strum_kind {
        TabStrumKind::Up => {
            vel *= 0.76 - frac * 0.10;
        }
        TabStrumKind::Down => {
            // Slight U-curve: solid bass root, relaxed inner strings, articulate treble top
            let arc = 1.0 - 0.10 * (std::f64::consts::PI * frac).sin();
            vel *= arc;
        }
        TabStrumKind::Arpeggio => {
            vel *= 0.90 + 0.08 * frac;
        }
        TabStrumKind::None if total_notes == 1 => {
            // Soften alternating non-accent fingerstyle inner notes slightly to activate soft layers
            let metric_dip = if !step.accent && (event_id & 1) == 1 {
                1.0 - f64::from(perf.velocity_spread) * 0.14
            } else {
                1.0
            };
            vel *= metric_dip;
        }
        TabStrumKind::None => {}
    }

    // Articulation dynamics
    match note.articulation {
        TabArticulation::Ghost => vel *= 0.44,
        TabArticulation::Tap => vel *= 0.78,
        TabArticulation::NaturalHarmonic | TabArticulation::ArtificialHarmonic => vel *= 0.84,
        TabArticulation::PinchHarmonic => vel *= 1.08,
        TabArticulation::Normal => {}
    }

    // Deterministic micro-velocity jitter (+/- 4 scaled by spread) to prevent mechanical flatness
    if perf.round_robin && perf.velocity_spread > 0.05 {
        let hash = event_id.wrapping_mul(2654435761) >> 24;
        let signed = ((hash % 9) as f64 - 4.0) * f64::from(perf.velocity_spread);
        vel += signed;
    }

    // Hard cap at 120 so steel guitar never accidentally enters the 121-127 MRTNSLD slide layer
    vel.round().clamp(18.0, 120.0) as i32
}

/// Computes physically accurate sounding MIDI pitch for guitar natural harmonics from the
/// open string pitch (`pitch - fret`) and harmonic nodal fret, instead of blindly transposing +12.
pub(super) fn natural_harmonic_pitch(pitch: i32, fret: Option<u8>) -> i32 {
    let Some(f) = fret else {
        return pitch;
    };
    let open = pitch - i32::from(f);
    let harmonic = match f {
        12 => open + 12,       // 2nd harmonic (1/2 string length = octave, matches written fret 12)
        7 | 19 => open + 19,   // 3rd harmonic (1/3 string length = octave + P5)
        5 | 24 => open + 24,   // 4th harmonic (1/4 string length = 2 octaves)
        4 | 9 | 16 => open + 28, // 5th harmonic (1/5 string length = 2 octaves + M3)
        3 => open + 31,        // 6th harmonic (~1/6 string length = 2 octaves + P5)
        _ => pitch,
    };
    if harmonic <= 108 {
        harmonic
    } else if open + 12 <= 108 {
        open + 12
    } else {
        pitch
    }
}

/// Returns the effective sounding MIDI pitch after applying natural/artificial/pinch harmonic
/// nodal shifts, shared by key triggering, voice tracking, and `PitchMotion` base calculation (B2).
pub(super) fn effective_sounding_pitch(pitch: i32, note: &TabPlaybackNote) -> i32 {
    match note.articulation {
        TabArticulation::NaturalHarmonic => natural_harmonic_pitch(pitch, note.fret),
        TabArticulation::ArtificialHarmonic if pitch <= 84 => pitch + 12,
        TabArticulation::PinchHarmonic if pitch <= 82 => pitch + 12,
        _ => pitch,
    }
}

/// Returns `(midi_key_to_trigger, counter_bend_semitones)` for zero-footprint neighbor-zone round-robin.
pub(super) fn resolve_key_and_counter_bend(
    sounding_pitch: i32,
    note: &TabPlaybackNote,
    repeat_streak: u8,
    event_id: usize,
    perf: PerformanceSpec,
    allow_round_robin: bool,
) -> (i32, f64) {
    let target_pitch = sounding_pitch;

    if !allow_round_robin
        || !perf.round_robin
        || repeat_streak == 0
        || note.grace.is_some()
        || note.pitch_effect.is_some()
        || note.link_to_next != TabPlaybackLink::None
        || !(42..=84).contains(&target_pitch)
    {
        return (target_pitch, 0.0);
    }

    match (event_id + usize::from(repeat_streak)) % 3 {
        1 => (target_pitch - 1, 1.0),
        2 => (target_pitch + 1, -1.0),
        _ => (target_pitch, 0.0),
    }
}

/// Real per-step tone-color targets applied via biquads in `render.rs` (since RustySynth 1.3.8
/// does not honor MIDI CC74 filter brightness without custom SF2 modulators).
#[derive(Clone, Copy, Debug, PartialEq)]
pub(super) struct StepTimbreProfile {
    pub pan: i32,
    pub lpf_hz: f32,
    pub shelf_db: f32,
    pub bell_boost_db: f32,
}

impl StepTimbreProfile {
    pub(super) const NEUTRAL: Self = Self {
        pan: 64,
        lpf_hz: 18_000.0,
        shelf_db: 0.0,
        bell_boost_db: 0.0,
    };

    pub(super) fn is_neutral(self) -> bool {
        self.lpf_hz >= 17_500.0
            && self.shelf_db.abs() < 0.05
            && self.bell_boost_db.abs() < 0.05
    }
}

/// Computes stereo pan (MIDI CC10) and real audible filter targets tailored to string gauge,
/// fret position, palm-mute damping, legato softness, and harmonic overtone shimmer.
pub(super) fn string_timbre_profile(
    string: usize,
    note: &TabPlaybackNote,
    damped: bool,
    was_legato: bool,
    perf: PerformanceSpec,
) -> StepTimbreProfile {
    let pan = if perf.sustain_mode == SustainMode::StrictWritten {
        64
    } else {
        70 - (string.min(5) as i32 * 2)
    };

    if perf.sustain_mode == SustainMode::StrictWritten
        && !damped
        && !was_legato
        && note.articulation == TabArticulation::Normal
    {
        return StepTimbreProfile { pan, ..StepTimbreProfile::NEUTRAL };
    }

    let mut lpf_hz = 18_000.0_f32;
    let mut shelf_db = 0.0_f32;
    let mut bell_boost_db = 0.0_f32;

    if perf.sustain_mode != SustainMode::StrictWritten {
        // Thicker bass strings and higher frets naturally roll off upper partials (1.8-6 kHz)
        let fret = f32::from(note.fret.unwrap_or(0).min(18));
        let string_idx = string.min(5) as f32;
        shelf_db += (2.0 - string_idx) * 0.65 - fret * 0.34;
        lpf_hz = (14_500.0 - fret * 420.0 - string_idx * 950.0).clamp(3_600.0, 15_500.0);
    }

    if damped {
        let depth = perf.palm_mute_depth.clamp(0.0, 1.0);
        let pm_cutoff = 4_200.0 - depth * 2_850.0; // 4200 Hz -> 1350 Hz real palm-mute darkening
        lpf_hz = lpf_hz.min(pm_cutoff);
        shelf_db -= 2.2 + depth * 4.5;
    }

    if was_legato {
        shelf_db -= 2.2;
        lpf_hz = lpf_hz.min(8_800.0);
    }

    match note.articulation {
        TabArticulation::Ghost => {
            shelf_db -= 3.6;
            lpf_hz = lpf_hz.min(5_200.0);
        }
        TabArticulation::NaturalHarmonic
        | TabArticulation::ArtificialHarmonic
        | TabArticulation::PinchHarmonic => {
            // Glassy bell overtone clarity so a 12th-fret harmonic at E5 differs clearly from fretted E5
            lpf_hz = lpf_hz.max(15_500.0);
            shelf_db = (shelf_db + 3.2).clamp(-1.0, 5.5);
            bell_boost_db = 4.2;
        }
        TabArticulation::Tap => {
            shelf_db -= 2.0;
            lpf_hz = lpf_hz.min(7_600.0);
        }
        TabArticulation::Normal => {}
    }

    StepTimbreProfile {
        pan,
        lpf_hz: lpf_hz.clamp(1_100.0, 18_000.0),
        shelf_db: shelf_db.clamp(-9.0, 6.0),
        bell_boost_db: bell_boost_db.clamp(0.0, 6.0),
    }
}
