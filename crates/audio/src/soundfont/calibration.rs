use super::{GuitarTone, ResolvedTone, SAMPLE_RATE, resolve_guitar_tone, resolve_tone_key};
use crate::dsp::{PerformanceSpec, ToneDspAssets, ToneDspConfig, ToneDspProcessor};
use rustysynth::{SoundFont, Synthesizer, SynthesizerSettings};
use std::sync::Arc;

/// Target K-weighted RMS for a reference C-major strum (~-15.4 LUFS, sits cleanly
/// alongside mastered backing tracks and leaves headroom for accented 6-string strums).
const TARGET_CHORD_K_RMS: f32 = 0.17;
/// Target K-weighted RMS for single-note Web Audio samples, leaving clean transient
/// headroom below the soft limiter while matching native `render_tab` balance.
const TARGET_NOTE_K_RMS: f32 = 0.15;
const MIN_CALIBRATION_GAIN: f32 = 0.15;
const MAX_CALIBRATION_GAIN: f32 = 10.0;

#[derive(Clone, Copy, Debug)]
pub struct ToneCalibration {
    pub chord_studio_on: f32,
    pub chord_studio_off: f32,
    pub note_studio_on: f32,
    pub note_studio_off: f32,
}

impl ToneCalibration {
    pub fn chord_gain(self, studio: bool) -> f32 {
        if studio { self.chord_studio_on } else { self.chord_studio_off }
    }

    pub fn note_gain(self, studio: bool) -> f32 {
        if studio { self.note_studio_on } else { self.note_studio_off }
    }
}

/// Exact ITU-R BS.1770-4 K-weighting filter for 48 kHz stereo PCM so acoustic, nylon,
/// clean electric, and overdrive guitars match in perceived loudness rather than raw peak.
pub fn k_weighted_rms(interleaved_stereo: &[f32]) -> f32 {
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

pub fn select_preset(bank: &SoundFont, program: i32) -> Result<(i32, i32), String> {
    let preset = bank
        .get_presets()
        .iter()
        .filter(|preset| (0..128).contains(&preset.get_bank_number()))
        .min_by_key(|preset| (preset.get_patch_number() != program, preset.get_bank_number()))
        .ok_or("吉他 SoundFont 没有可用的预设。")?;
    Ok((preset.get_bank_number(), preset.get_patch_number()))
}

pub fn gain_for_k_rms(measured_rms: f32, target_rms: f32) -> f32 {
    if !measured_rms.is_finite() || measured_rms < 1e-4 {
        1.0
    } else {
        (target_rms / measured_rms).clamp(MIN_CALIBRATION_GAIN, MAX_CALIBRATION_GAIN)
    }
}

pub fn match_chord_loudness_gain(interleaved_stereo: &[f32]) -> f32 {
    let skip = (SAMPLE_RATE as usize * 20 / 1000) * 2;
    let rms = k_weighted_rms(&interleaved_stereo[skip.min(interleaved_stereo.len())..]);
    gain_for_k_rms(rms, TARGET_CHORD_K_RMS)
}

#[allow(clippy::too_many_arguments)]
fn probe_chord_k_rms_dsp(
    bank: &Arc<SoundFont>,
    bank_number: i32,
    patch_number: i32,
    tone: GuitarTone,
    custom: bool,
    perf: PerformanceSpec,
    dsp: &ToneDspConfig,
    assets: &ToneDspAssets,
    enable_dsp: bool,
) -> Result<f32, String> {
    let chord = stringnote_score::chord_audition_step([None, Some(3), Some(2), Some(0), Some(1), Some(0)], "")?;
    let mut stereo = super::render_tab_dry_pcm(
        [chord],
        120.0,
        bank,
        bank_number,
        patch_number,
        perf,
        dsp.legacy_classic,
    )?;
    let frames = (SAMPLE_RATE as usize * 55) / 100;
    stereo.truncate(frames * 2);
    if enable_dsp {
        if dsp.legacy_classic {
            crate::tone_shape::shape_legacy(&mut stereo, SAMPLE_RATE, tone, custom, true);
        } else {
            let mut proc = ToneDspProcessor::new(SAMPLE_RATE, tone, custom, dsp, assets, 120.0);
            proc.process_interleaved(&mut stereo);
        }
    } else if dsp.legacy_classic && !dsp.bypass {
        crate::tone_shape::shape_legacy(&mut stereo, SAMPLE_RATE, tone, custom, false);
    }
    let skip = (SAMPLE_RATE as usize * 20 / 1000) * 2;
    Ok(k_weighted_rms(&stereo[skip.min(stereo.len())..]))
}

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
    let pre_roll = (sample_rate as usize * 15) / 10_000;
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

#[allow(clippy::too_many_arguments)]
fn probe_note_k_rms_dsp(
    bank: &Arc<SoundFont>,
    bank_number: i32,
    patch_number: i32,
    tone: GuitarTone,
    custom: bool,
    perf: PerformanceSpec,
    dsp: &ToneDspConfig,
    assets: &ToneDspAssets,
    enable_dsp: bool,
) -> Result<f32, String> {
    const PROBE_MIDIS: [i32; 3] = [45, 55, 64];
    let active_frames = (SAMPLE_RATE as usize * 45) / 100;
    let extra_frames = (SAMPLE_RATE as usize * 80) / 1000;
    let total_frames = active_frames + extra_frames;
    let mut settings = SynthesizerSettings::new(SAMPLE_RATE as i32);
    settings.enable_reverb_and_chorus = dsp.legacy_classic;
    let mut left = [0.0_f32; 1024];
    let mut right = [0.0_f32; 1024];
    let mut stereo = Vec::with_capacity(total_frames * 2);
    let mut sum_sq = 0.0_f64;
    let vel = single_note_velocity(perf, dsp.legacy_classic);
    for midi in PROBE_MIDIS {
        let mut synth = Synthesizer::new(bank, &settings).map_err(|error| error.to_string())?;
        synth.process_midi_message(0, 0xB0, 0, bank_number);
        synth.process_midi_message(0, 0xC0, patch_number, 0);
        synth.note_on(0, midi, vel);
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
        if enable_dsp {
            if dsp.legacy_classic {
                crate::tone_shape::shape_legacy(&mut stereo, SAMPLE_RATE, tone, custom, true);
            } else {
                let mut proc = ToneDspProcessor::new(SAMPLE_RATE, tone, custom, dsp, assets, 120.0);
                proc.process_interleaved(&mut stereo);
            }
        } else if dsp.legacy_classic && !dsp.bypass {
            crate::tone_shape::shape_legacy(&mut stereo, SAMPLE_RATE, tone, custom, false);
        }
        // Downmix to mono matching `render_guitar_note_samples_resolved` so stereo reverb/width
        // never under-calibrates mono Web Audio single-note playback.
        for pair in stereo.as_chunks_mut::<2>().0 {
            let mono = (pair[0] + pair[1]) * 0.5;
            pair[0] = mono;
            pair[1] = mono;
        }
        let trim = leading_silence_frames(&stereo, 2, SAMPLE_RATE);
        let start = (trim * 2).min(stereo.len());
        let end = ((trim + active_frames) * 2).min(stereo.len());
        let rms = f64::from(k_weighted_rms(&stereo[start..end]));
        sum_sq += rms * rms;
    }
    Ok((sum_sq / PROBE_MIDIS.len() as f64).sqrt() as f32)
}

fn single_note_velocity(perf: PerformanceSpec, legacy_classic: bool) -> i32 {
    if legacy_classic {
        112
    } else {
        (68.0 + f64::from(perf.pick_intensity) * 32.0).round().clamp(52.0, 108.0) as i32
    }
}

#[allow(clippy::too_many_arguments)]
pub(super) fn calibrate_resolved(
    bank: &Arc<SoundFont>,
    bank_number: i32,
    patch_number: i32,
    tone: GuitarTone,
    custom: bool,
    perf: PerformanceSpec,
    dsp: &ToneDspConfig,
    assets: &ToneDspAssets,
) -> Result<ToneCalibration, String> {
    let chord_on = probe_chord_k_rms_dsp(bank, bank_number, patch_number, tone, custom, perf, dsp, assets, true)?;
    let chord_off = probe_chord_k_rms_dsp(bank, bank_number, patch_number, tone, custom, perf, dsp, assets, false)?;
    let note_on = probe_note_k_rms_dsp(bank, bank_number, patch_number, tone, custom, perf, dsp, assets, true)?;
    let note_off = probe_note_k_rms_dsp(bank, bank_number, patch_number, tone, custom, perf, dsp, assets, false)?;
    Ok(ToneCalibration {
        chord_studio_on: gain_for_k_rms(chord_on, TARGET_CHORD_K_RMS),
        chord_studio_off: gain_for_k_rms(chord_off, TARGET_CHORD_K_RMS),
        note_studio_on: gain_for_k_rms(note_on, TARGET_NOTE_K_RMS),
        note_studio_off: gain_for_k_rms(note_off, TARGET_NOTE_K_RMS),
    })
}

pub(super) fn calibrate_bank(
    bank: &Arc<SoundFont>,
    program: i32,
    tone: GuitarTone,
    custom: bool,
) -> Result<ToneCalibration, String> {
    let (bank_number, patch_number) = select_preset(bank, program)?;
    let classic_dsp = ToneDspConfig { legacy_classic: true, ..ToneDspConfig::default() };
    calibrate_resolved(
        bank,
        bank_number,
        patch_number,
        tone,
        custom,
        PerformanceSpec::classic(),
        &classic_dsp,
        &ToneDspAssets::default(),
    )
}

/// Renders a batch of individual guitar note samples (mono i16 PCM) using the selected SoundFont
/// and active Tone Preset DSP chain.
pub fn render_guitar_note_samples(midis: &[u8], tone: GuitarTone) -> Result<Vec<u8>, String> {
    let resolved = resolve_guitar_tone(tone)?;
    render_guitar_note_samples_resolved(midis, &resolved)
}

pub fn render_guitar_note_samples_for_key(midis: &[u8], tone_key: &str) -> Result<Vec<u8>, String> {
    let resolved = resolve_tone_key(tone_key)?;
    render_guitar_note_samples_resolved(midis, &resolved)
}

pub fn render_guitar_note_samples_resolved(midis: &[u8], resolved: &ResolvedTone) -> Result<Vec<u8>, String> {
    if midis.is_empty() || midis.len() > 64 {
        return Err("采样音符数量需在 1–64 之间。".into());
    }
    let frames = (SAMPLE_RATE as usize * 115) / 100;
    let gate = (SAMPLE_RATE as usize * 95) / 100;
    let apply_dsp = if resolved.dsp.legacy_classic {
        crate::tone_shape::studio_tone() && !resolved.dsp.bypass
    } else {
        !resolved.dsp.bypass
    };
    let note_gain = resolved.calibration.note_gain(apply_dsp);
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
    let mut settings = SynthesizerSettings::new(SAMPLE_RATE as i32);
    settings.enable_reverb_and_chorus = resolved.dsp.legacy_classic;
    let mut left = [0.0_f32; 1024];
    let mut right = [0.0_f32; 1024];
    let mut stereo = Vec::with_capacity(frames * 2);
    let vel = single_note_velocity(resolved.performance, resolved.dsp.legacy_classic);

    for midi in unique {
        let mut synth = Synthesizer::new(&resolved.bank, &settings).map_err(|error| error.to_string())?;
        synth.process_midi_message(0, 0xB0, 0, resolved.bank_number);
        synth.process_midi_message(0, 0xC0, resolved.patch_number, 0);
        synth.note_on(0, i32::from(midi), vel);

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

        if apply_dsp {
            if resolved.dsp.legacy_classic {
                crate::tone_shape::shape_legacy(&mut stereo, SAMPLE_RATE, resolved.category, resolved.custom_sf2, true);
            } else {
                let mut proc = ToneDspProcessor::new(
                    SAMPLE_RATE,
                    resolved.category,
                    resolved.custom_sf2,
                    &resolved.dsp,
                    &resolved.dsp_assets,
                    120.0,
                );
                proc.process_interleaved(&mut stereo);
            }
        } else if resolved.dsp.legacy_classic && !resolved.dsp.bypass {
            crate::tone_shape::shape_legacy(&mut stereo, SAMPLE_RATE, resolved.category, resolved.custom_sf2, false);
        }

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
