use super::{GuitarTone, SAMPLE_RATE};
use rustysynth::{SoundFont, Synthesizer, SynthesizerSettings};
use std::sync::Arc;

/// Target K-weighted RMS for a reference C-major strum (~-15.4 LUFS, sits cleanly
/// alongside mastered backing tracks and leaves headroom for accented 6-string strums).
const TARGET_CHORD_K_RMS: f32 = 0.17;
/// Target K-weighted RMS for single-note Web Audio samples (velocity 112), leaving
/// clean transient headroom below the soft limiter while matching native `render_tab` balance.
const TARGET_NOTE_K_RMS: f32 = 0.15;
const MIN_CALIBRATION_GAIN: f32 = 0.15;
const MAX_CALIBRATION_GAIN: f32 = 8.0;

#[derive(Clone, Copy)]
pub(super) struct ToneCalibration {
    pub(super) chord_studio_on: f32,
    pub(super) chord_studio_off: f32,
    pub(super) note_studio_on: f32,
    pub(super) note_studio_off: f32,
}

impl ToneCalibration {
    pub(super) fn chord_gain(self, studio: bool) -> f32 {
        if studio { self.chord_studio_on } else { self.chord_studio_off }
    }

    pub(super) fn note_gain(self, studio: bool) -> f32 {
        if studio { self.note_studio_on } else { self.note_studio_off }
    }
}

/// Exact ITU-R BS.1770-4 K-weighting filter for 48 kHz stereo PCM so acoustic, nylon,
/// clean electric, and overdrive guitars match in perceived loudness rather than raw peak.
pub(super) fn k_weighted_rms(interleaved_stereo: &[f32]) -> f32 {
    if interleaved_stereo.len() < 2 {
        return 0.0;
    }
    #[derive(Clone, Copy, Default)]
    struct Stage {
        z1: f64,
        z2: f64,
    }
    impl Stage {
        fn tick(&mut self, x: f64, b: [f64; 3], a: [f64; 2]) -> f64 {
            let y = b[0] * x + self.z1;
            self.z1 = b[1] * x - a[0] * y + self.z2;
            self.z2 = b[2] * x - a[1] * y;
            y
        }
    }
    const SHELF_B: [f64; 3] = [1.53512485958697, -2.69169618940638, 1.19839281085285];
    const SHELF_A: [f64; 2] = [-1.69065929318241, 0.73248077421585];
    const HP_B: [f64; 3] = [1.0, -2.0, 1.0];
    const HP_A: [f64; 2] = [-1.99004745483398, 0.99007225036621];

    let mut shelf = [Stage::default(); 2];
    let mut hp = [Stage::default(); 2];
    let mut energy = 0.0_f64;
    let mut frames = 0usize;
    for pair in interleaved_stereo.as_chunks::<2>().0 {
        for (ch, &sample) in pair.iter().enumerate() {
            let s1 = shelf[ch].tick(f64::from(sample), SHELF_B, SHELF_A);
            let s2 = hp[ch].tick(s1, HP_B, HP_A);
            energy += s2 * s2;
        }
        frames += 1;
    }
    if frames == 0 {
        0.0
    } else {
        (energy / (2.0 * frames as f64)).sqrt() as f32
    }
}

/// Stateless per-sample soft limiter above 0.86 with a -0.13 dBFS true-peak ceiling (0.985).
/// Identity for |x| <= 0.86 so clean tones remain uncolored and windowed renders stay bit-identical.
pub(crate) fn soft_limit(sample: f32) -> f32 {
    if !sample.is_finite() {
        return 0.0;
    }
    const KNEE: f32 = 0.86;
    const CEILING: f32 = 0.985;
    let abs = sample.abs();
    if abs <= KNEE {
        sample
    } else {
        let headroom = CEILING - KNEE;
        sample.signum() * (KNEE + headroom * ((abs - KNEE) / headroom).tanh())
    }
}

pub(super) fn select_preset(bank: &SoundFont, program: i32) -> Result<(i32, i32), String> {
    let preset = bank
        .get_presets()
        .iter()
        .filter(|preset| (0..128).contains(&preset.get_bank_number()))
        .min_by_key(|preset| (preset.get_patch_number() != program, preset.get_bank_number()))
        .ok_or("吉他 SoundFont 没有可用的预设。")?;
    Ok((preset.get_bank_number(), preset.get_patch_number()))
}

fn probe_chord_k_rms(
    bank: &Arc<SoundFont>,
    bank_number: i32,
    patch_number: i32,
    tone: GuitarTone,
    custom: bool,
    studio: bool,
) -> Result<f32, String> {
    const PROBE_NOTES: [i32; 5] = [48, 52, 55, 60, 64]; // Standard open C major chord
    let frames = (SAMPLE_RATE as usize * 55) / 100; // 0.55s
    let strum_gap = (SAMPLE_RATE as usize * 18) / 1000; // 18ms strum
    let settings = SynthesizerSettings::new(SAMPLE_RATE as i32);
    let mut synth = Synthesizer::new(bank, &settings).map_err(|error| error.to_string())?;
    for ch in 0..PROBE_NOTES.len() as i32 {
        synth.process_midi_message(ch, 0xB0, 0, bank_number);
        synth.process_midi_message(ch, 0xC0, patch_number, 0);
        synth.process_midi_message(ch, 0xB0, 11, 127);
    }
    let mut stereo = Vec::with_capacity(frames * 2);
    let mut left = [0.0_f32; 1024];
    let mut right = [0.0_f32; 1024];
    let mut rendered = 0usize;
    let mut render_to = |synth: &mut Synthesizer, target: usize| {
        while rendered < target {
            let chunk = (target - rendered).min(left.len());
            synth.render(&mut left[..chunk], &mut right[..chunk]);
            for i in 0..chunk {
                stereo.push(left[i]);
                stereo.push(right[i]);
            }
            rendered += chunk;
        }
    };
    for (idx, &midi) in PROBE_NOTES.iter().enumerate() {
        if idx > 0 {
            render_to(&mut synth, idx * strum_gap);
        }
        synth.note_on(idx as i32, midi, 90 - idx as i32 * 2);
    }
    render_to(&mut synth, frames);
    crate::tone_shape::shape(&mut stereo, SAMPLE_RATE, tone, custom, studio);
    let skip = (SAMPLE_RATE as usize * 20 / 1000) * 2;
    Ok(k_weighted_rms(&stereo[skip.min(stereo.len())..]))
}

/// Detects dead leading silence before a plucked note's attack transient so
/// Web Audio single-note samples across SoundFont zones trigger with uniform
/// rhythmic onset (within ~2 ms) instead of 5–48 ms per-zone jitter.
pub(super) fn leading_silence_frames(samples: &[f32], channels: usize, sample_rate: u32) -> usize {
    if channels == 0 || samples.len() < channels {
        return 0;
    }
    let total_frames = samples.len() / channels;
    let peak_frames = ((sample_rate as usize * 250) / 1000).min(total_frames);
    let mut peak = 0.0_f32;
    for frame in 0..peak_frames {
        let mut amp = 0.0_f32;
        for ch in 0..channels {
            amp = amp.max(samples[frame * channels + ch].abs());
        }
        peak = peak.max(amp);
    }
    if !peak.is_finite() || peak < 1e-4 {
        return 0;
    }
    let threshold = peak * 0.12;
    let max_search = ((sample_rate as usize * 80) / 1000).min(total_frames);
    let onset = (0..max_search).find(|&frame| {
        (0..channels).any(|ch| samples[frame * channels + ch].abs() >= threshold)
    });
    let Some(onset) = onset else {
        return 0;
    };
    let pre_roll = (sample_rate as usize * 15) / 10_000; // 1.5 ms pre-attack ramp
    onset.saturating_sub(pre_roll)
}

pub(super) fn trim_leading_silence_mono(mono: &mut Vec<f32>, sample_rate: u32) {
    let trim = leading_silence_frames(mono, 1, sample_rate);
    if trim == 0 {
        return;
    }
    mono.drain(..trim);
    let fade_in = ((sample_rate as usize * 15) / 10_000).min(mono.len());
    for (idx, sample) in mono.iter_mut().take(fade_in).enumerate() {
        *sample *= (idx as f32) / (fade_in as f32);
    }
}

fn probe_note_k_rms(
    bank: &Arc<SoundFont>,
    bank_number: i32,
    patch_number: i32,
    tone: GuitarTone,
    custom: bool,
    studio: bool,
) -> Result<f32, String> {
    const PROBE_MIDIS: [i32; 3] = [45, 55, 64]; // A2, G3, E4 across guitar register
    let active_frames = (SAMPLE_RATE as usize * 45) / 100; // 0.45s active pluck + sustain
    let extra_frames = (SAMPLE_RATE as usize * 80) / 1000; // headroom for leading-silence trim
    let total_frames = active_frames + extra_frames;
    let settings = SynthesizerSettings::new(SAMPLE_RATE as i32);
    let mut left = [0.0_f32; 1024];
    let mut right = [0.0_f32; 1024];
    let mut stereo = Vec::with_capacity(total_frames * 2);
    let mut sum_sq = 0.0_f64;
    for midi in PROBE_MIDIS {
        let mut synth = Synthesizer::new(bank, &settings).map_err(|error| error.to_string())?;
        synth.process_midi_message(0, 0xB0, 0, bank_number);
        synth.process_midi_message(0, 0xC0, patch_number, 0);
        synth.note_on(0, midi, 112);
        stereo.clear();
        let mut done = 0usize;
        while done < total_frames {
            let chunk = (total_frames - done).min(left.len());
            synth.render(&mut left[..chunk], &mut right[..chunk]);
            for i in 0..chunk {
                stereo.push(left[i]);
                stereo.push(right[i]);
            }
            done += chunk;
        }
        crate::tone_shape::shape(&mut stereo, SAMPLE_RATE, tone, custom, studio);
        let trim = leading_silence_frames(&stereo, 2, SAMPLE_RATE);
        let start = (trim * 2).min(stereo.len());
        let end = ((trim + active_frames) * 2).min(stereo.len());
        let rms = f64::from(k_weighted_rms(&stereo[start..end]));
        sum_sq += rms * rms;
    }
    Ok((sum_sq / PROBE_MIDIS.len() as f64).sqrt() as f32)
}

fn gain_for_rms(measured_rms: f32, target_rms: f32) -> f32 {
    if !measured_rms.is_finite() || measured_rms < 1e-4 {
        1.0
    } else {
        (target_rms / measured_rms).clamp(MIN_CALIBRATION_GAIN, MAX_CALIBRATION_GAIN)
    }
}

pub(super) fn calibrate_bank(
    bank: &Arc<SoundFont>,
    program: i32,
    tone: GuitarTone,
    custom: bool,
) -> Result<ToneCalibration, String> {
    let (bank_number, patch_number) = select_preset(bank, program)?;
    let chord_on = probe_chord_k_rms(bank, bank_number, patch_number, tone, custom, true)?;
    let chord_off = probe_chord_k_rms(bank, bank_number, patch_number, tone, custom, false)?;
    let note_on = probe_note_k_rms(bank, bank_number, patch_number, tone, custom, true)?;
    let note_off = probe_note_k_rms(bank, bank_number, patch_number, tone, custom, false)?;
    Ok(ToneCalibration {
        chord_studio_on: gain_for_rms(chord_on, TARGET_CHORD_K_RMS),
        chord_studio_off: gain_for_rms(chord_off, TARGET_CHORD_K_RMS),
        note_studio_on: gain_for_rms(note_on, TARGET_NOTE_K_RMS),
        note_studio_off: gain_for_rms(note_off, TARGET_NOTE_K_RMS),
    })
}

/// Renders a batch of individual guitar note samples (mono i16 PCM) using the selected SoundFont
/// and cabinet/overdrive tone shaper. Binary layout:
/// `[u32 sample_rate][u32 count]([u8 midi][u32 sample_len][i16 samples...])` (little-endian).
pub fn render_guitar_note_samples(midis: &[u8], tone: GuitarTone) -> Result<Vec<u8>, String> {
    if midis.is_empty() || midis.len() > 64 {
        return Err("采样音符数量需在 1–64 之间。".into());
    }
    let (bank, program, custom, calibration) = tone.bank()?;
    let (bank_number, patch_number) = select_preset(&bank, program)?;
    let frames = (SAMPLE_RATE as usize * 115) / 100; // 1.15s per note for drills, grooves & ear chords
    let gate = (SAMPLE_RATE as usize * 95) / 100;
    let studio = crate::tone_shape::studio_tone();
    let note_gain = calibration.note_gain(studio);
    let mut unique = Vec::with_capacity(midis.len());
    for &raw in midis {
        let clamped = raw.clamp(24, 108);
        if !unique.contains(&clamped) {
            unique.push(clamped);
        }
    }
    let mut out = Vec::with_capacity(8 + unique.len() * (5 + frames * 2));
    out.extend_from_slice(&SAMPLE_RATE.to_le_bytes());
    out.extend_from_slice(&(unique.len() as u32).to_le_bytes());
    let settings = SynthesizerSettings::new(SAMPLE_RATE as i32);
    let mut left = [0.0_f32; 1024];
    let mut right = [0.0_f32; 1024];
    let mut stereo = Vec::with_capacity(frames * 2);

    for midi in unique {
        let mut synth = Synthesizer::new(&bank, &settings).map_err(|error| error.to_string())?;
        synth.process_midi_message(0, 0xB0, 0, bank_number);
        synth.process_midi_message(0, 0xC0, patch_number, 0);
        synth.note_on(0, i32::from(midi), 112);

        stereo.clear();
        let mut done = 0;
        let mut released = false;
        while done < frames {
            if !released && done >= gate {
                synth.note_off(0, i32::from(midi));
                released = true;
            }
            let next_stop = if released { frames } else { gate };
            let chunk = (next_stop - done).min(left.len());
            synth.render(&mut left[..chunk], &mut right[..chunk]);
            for i in 0..chunk {
                stereo.push(left[i]);
                stereo.push(right[i]);
            }
            done += chunk;
        }

        crate::tone_shape::shape(&mut stereo, SAMPLE_RATE, tone, custom, studio);

        let mut mono = Vec::with_capacity(frames);
        for pair in stereo.as_chunks::<2>().0 {
            mono.push((pair[0] + pair[1]) * 0.5 * note_gain);
        }
        trim_leading_silence_mono(&mut mono, SAMPLE_RATE);
        let mono_len = mono.len();
        let fade = (SAMPLE_RATE as usize / 40).min(mono_len);
        let tail_start = mono_len.saturating_sub(fade);

        out.push(midi);
        out.extend_from_slice(&(mono_len as u32).to_le_bytes());
        for (idx, sample) in mono.into_iter().enumerate() {
            let env = if idx >= tail_start && fade > 0 {
                (mono_len.saturating_sub(idx) as f32) / (fade as f32)
            } else {
                1.0
            };
            let clamped = soft_limit(sample * env).clamp(-1.0, 1.0);
            let pcm16 = (clamped * 32767.0).round() as i16;
            out.extend_from_slice(&pcm16.to_le_bytes());
        }
    }

    Ok(out)
}
