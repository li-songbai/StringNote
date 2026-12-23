use crate::{
    PreparedTrack,
    tab_expression::{mix_strike, pitch_at},
};
use rustysynth::{SoundFont, Synthesizer, SynthesizerSettings};
use std::{
    io::Cursor,
    num::{NonZeroU16, NonZeroU32},
    sync::{
        Arc, OnceLock, RwLock,
        atomic::{AtomicU64, Ordering},
    },
};
use stringnote_score::{TabPitchEffect, TabPlaybackLink, TabPlaybackStep, TabStrike};

const SAMPLE_RATE: u32 = 48_000;
const BEND_RANGE: i32 = 12;
/// 15 isolated MIDI melody channels (skipping GM percussion channel 9).
const MELODY_CHANNELS: [i32; 15] = [0, 1, 2, 3, 4, 5, 6, 7, 8, 10, 11, 12, 13, 14, 15];
type Bank = OnceLock<Result<Arc<SoundFont>, String>>;
type GainCache = OnceLock<ToneCalibration>;
pub const MAX_CUSTOM_SOUNDFONT_BYTES: usize = 64 * 1024 * 1024;
/// Target K-weighted RMS for a reference C-major strum (~-15.4 LUFS, sits cleanly
/// alongside mastered backing tracks and leaves headroom for accented 6-string strums).
const TARGET_CHORD_K_RMS: f32 = 0.17;
/// Target K-weighted RMS for single-note Web Audio samples (velocity 112), leaving
/// clean transient headroom below the soft limiter while matching native `render_tab` balance.
const TARGET_NOTE_K_RMS: f32 = 0.15;
const MIN_CALIBRATION_GAIN: f32 = 0.15;
const MAX_CALIBRATION_GAIN: f32 = 8.0;

#[derive(Clone, Copy)]
struct ToneCalibration {
    chord_studio_on: f32,
    chord_studio_off: f32,
    note_studio_on: f32,
    note_studio_off: f32,
}

impl ToneCalibration {
    fn chord_gain(self, studio: bool) -> f32 {
        if studio { self.chord_studio_on } else { self.chord_studio_off }
    }

    fn note_gain(self, studio: bool) -> f32 {
        if studio { self.note_studio_on } else { self.note_studio_off }
    }
}

static OVERRIDES: RwLock<[Option<(CustomSoundFont, ToneCalibration)>; 4]> =
    RwLock::new([None, None, None, None]);
static CUSTOM_SOUNDFONT_VERSION: AtomicU64 = AtomicU64::new(0);

pub fn custom_soundfont_version() -> u64 {
    CUSTOM_SOUNDFONT_VERSION.load(Ordering::Acquire)
}

#[derive(Clone)]
pub struct CustomSoundFont(Arc<SoundFont>);

#[derive(Clone)]
pub struct PreparedCustomSoundFont(CustomSoundFont, ToneCalibration);

fn read_u16_le(bytes: &[u8], offset: usize) -> Option<u16> {
    Some(u16::from_le_bytes(bytes.get(offset..offset + 2)?.try_into().ok()?))
}

fn read_u32_le(bytes: &[u8], offset: usize) -> Option<u32> {
    Some(u32::from_le_bytes(bytes.get(offset..offset + 4)?.try_into().ok()?))
}

fn validate_sf2_structure(data: &[u8]) -> Result<(), String> {
    let bad = || "SoundFont 文件结构损坏或不受支持。".to_string();
    let mut smpl_samples: Option<u64> = None;
    let mut phdr: Option<&[u8]> = None;
    let mut pbag: Option<&[u8]> = None;
    let mut pmod: Option<&[u8]> = None;
    let mut pgen: Option<&[u8]> = None;
    let mut inst: Option<&[u8]> = None;
    let mut ibag: Option<&[u8]> = None;
    let mut imod: Option<&[u8]> = None;
    let mut igen: Option<&[u8]> = None;
    let mut shdr: Option<&[u8]> = None;

    let mut pos = 12_usize;
    while pos < data.len() {
        let id = data.get(pos..pos + 4).ok_or_else(bad)?;
        let size = read_u32_le(data, pos + 4).ok_or_else(bad)? as usize;
        let payload_start = pos.checked_add(8).ok_or_else(bad)?;
        let payload_end = payload_start.checked_add(size).ok_or_else(bad)?;
        if payload_end > data.len() {
            return Err(bad());
        }
        if id == b"LIST" {
            let list_type = data.get(payload_start..payload_start + 4).ok_or_else(bad)?;
            let mut sub = payload_start + 4;
            while sub < payload_end {
                let sub_id = data.get(sub..sub + 4).ok_or_else(bad)?;
                let sub_size = read_u32_le(data, sub + 4).ok_or_else(bad)? as usize;
                let sub_start = sub.checked_add(8).ok_or_else(bad)?;
                let sub_end = sub_start.checked_add(sub_size).ok_or_else(bad)?;
                if sub_end > payload_end {
                    return Err(bad());
                }
                let slice = &data[sub_start..sub_end];
                match (list_type, sub_id) {
                    (b"sdta", b"smpl") => {
                        if !sub_size.is_multiple_of(2) || sub_size == 0 {
                            return Err(bad());
                        }
                        smpl_samples = Some((sub_size / 2) as u64);
                    }
                    (b"pdta", b"phdr") => phdr = Some(slice),
                    (b"pdta", b"pbag") => pbag = Some(slice),
                    (b"pdta", b"pmod") => pmod = Some(slice),
                    (b"pdta", b"pgen") => pgen = Some(slice),
                    (b"pdta", b"inst") => inst = Some(slice),
                    (b"pdta", b"ibag") => ibag = Some(slice),
                    (b"pdta", b"imod") => imod = Some(slice),
                    (b"pdta", b"igen") => igen = Some(slice),
                    (b"pdta", b"shdr") => shdr = Some(slice),
                    _ => {}
                }
                sub = sub_end.checked_add(sub_size & 1).ok_or_else(bad)?;
            }
        }
        pos = payload_end.checked_add(size & 1).ok_or_else(bad)?;
    }

    let smpl_samples = smpl_samples.ok_or_else(bad)?;
    let (phdr, pbag, pmod, pgen, inst, ibag, imod, igen, shdr) = (
        phdr.ok_or_else(bad)?,
        pbag.ok_or_else(bad)?,
        pmod.ok_or_else(bad)?,
        pgen.ok_or_else(bad)?,
        inst.ok_or_else(bad)?,
        ibag.ok_or_else(bad)?,
        imod.ok_or_else(bad)?,
        igen.ok_or_else(bad)?,
        shdr.ok_or_else(bad)?,
    );
    if !phdr.len().is_multiple_of(38)
        || !pbag.len().is_multiple_of(4)
        || !pmod.len().is_multiple_of(10)
        || !pgen.len().is_multiple_of(4)
        || !inst.len().is_multiple_of(22)
        || !ibag.len().is_multiple_of(4)
        || !imod.len().is_multiple_of(10)
        || !igen.len().is_multiple_of(4)
        || !shdr.len().is_multiple_of(46)
    {
        return Err(bad());
    }
    let phdr_n = phdr.len() / 38;
    let pbag_n = pbag.len() / 4;
    let pmod_n = pmod.len() / 10;
    let pgen_n = pgen.len() / 4;
    let inst_n = inst.len() / 22;
    let ibag_n = ibag.len() / 4;
    let imod_n = imod.len() / 10;
    let igen_n = igen.len() / 4;
    let shdr_n = shdr.len() / 46;
    if phdr_n < 2 || pbag_n < 1 || inst_n < 2 || ibag_n < 1 || shdr_n < 2 {
        return Err(bad());
    }
    let check_monotonic = |table: &[u8], stride: usize, field_offset: usize, limit: usize| -> Result<(), String> {
        let mut prev = 0_usize;
        for record in table.chunks_exact(stride) {
            let value = usize::from(read_u16_le(record, field_offset).ok_or_else(bad)?);
            if value < prev || value > limit {
                return Err(bad());
            }
            prev = value;
        }
        Ok(())
    };
    check_monotonic(phdr, 38, 24, pbag_n)?;
    check_monotonic(pbag, 4, 0, pgen_n)?;
    check_monotonic(pbag, 4, 2, pmod_n)?;
    check_monotonic(inst, 22, 20, ibag_n)?;
    check_monotonic(ibag, 4, 0, igen_n)?;
    check_monotonic(ibag, 4, 2, imod_n)?;

    for record in shdr.as_chunks::<46>().0.iter().take(shdr_n - 1) {
        let start = u64::from(read_u32_le(record, 20).ok_or_else(bad)?);
        let end = u64::from(read_u32_le(record, 24).ok_or_else(bad)?);
        let loop_start = u64::from(read_u32_le(record, 28).ok_or_else(bad)?);
        let loop_end = u64::from(read_u32_le(record, 32).ok_or_else(bad)?);
        let sample_rate = read_u32_le(record, 36).ok_or_else(bad)?;
        let sample_type = read_u16_le(record, 44).ok_or_else(bad)?;
        // ROM samples (bit 15 set) are unsupported by rustysynth.
        if sample_type & 0x8000 != 0 {
            return Err(bad());
        }
        if !(4_000..=192_000).contains(&sample_rate) || start > end || end > smpl_samples {
            return Err(bad());
        }
        if (loop_start != 0 || loop_end != 0) && (loop_start > loop_end || loop_end > smpl_samples) {
            return Err(bad());
        }
    }
    Ok(())
}

impl CustomSoundFont {
    pub fn parse(bytes: &[u8]) -> Result<Self, String> {
        if bytes.len() < 12 || bytes.len() > MAX_CUSTOM_SOUNDFONT_BYTES
            || bytes.get(..4) != Some(b"RIFF") || bytes.get(8..12) != Some(b"sfbk")
        {
            return Err("请选择 64 MiB 以内的有效 SoundFont 2 文件。".into());
        }
        let length = u32::from_le_bytes(bytes[4..8].try_into().unwrap()) as usize;
        let end = length.checked_add(8).filter(|end| (12..=bytes.len()).contains(end))
            .ok_or("SoundFont 文件数据不完整。")?;
        validate_sf2_structure(&bytes[..end])?;
        let soundfont = SoundFont::new(&mut Cursor::new(&bytes[..end]))
            .map_err(|error| error.to_string())?;
        if !soundfont.get_presets().iter().any(|preset| (0..128).contains(&preset.get_bank_number())) {
            return Err("SoundFont 中没有可试听的乐器预设。".into());
        }
        Ok(Self(Arc::new(soundfont)))
    }
}

pub fn prepare_custom_soundfont(
    tone: GuitarTone,
    font: CustomSoundFont,
) -> Result<PreparedCustomSoundFont, String> {
    let program = tone.program(true);
    let calibration = calibrate_bank(&font.0, program, tone, true)?;
    Ok(PreparedCustomSoundFont(font, calibration))
}

pub fn apply_prepared_custom_soundfont(
    tone: GuitarTone,
    font: Option<PreparedCustomSoundFont>,
) -> Result<(), String> {
    let entry = font.map(|PreparedCustomSoundFont(font, calibration)| (font, calibration));
    OVERRIDES.write().map_err(|_| "音色槽暂不可用。")?[tone.slot()] = entry;
    CUSTOM_SOUNDFONT_VERSION.fetch_add(1, Ordering::AcqRel);
    Ok(())
}

pub fn set_custom_soundfont(tone: GuitarTone, font: Option<CustomSoundFont>) -> Result<(), String> {
    let prepared = font
        .map(|font| prepare_custom_soundfont(tone, font))
        .transpose()?;
    apply_prepared_custom_soundfont(tone, prepared)
}

/// Exact ITU-R BS.1770-4 K-weighting filter for 48 kHz stereo PCM so acoustic, nylon,
/// clean electric, and overdrive guitars match in perceived loudness rather than raw peak.
fn k_weighted_rms(interleaved_stereo: &[f32]) -> f32 {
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

/// Stateless per-sample soft limiter above 0.92. Identity for |x| <= 0.92 so clean tones
/// remain uncolored and windowed renders stay bit-identical to full-score renders.
fn soft_limit(sample: f32) -> f32 {
    if !sample.is_finite() {
        return 0.0;
    }
    const KNEE: f32 = 0.92;
    let abs = sample.abs();
    if abs <= KNEE {
        sample
    } else {
        let headroom = 1.0 - KNEE;
        sample.signum() * (KNEE + headroom * ((abs - KNEE) / headroom).tanh())
    }
}

fn select_preset(bank: &SoundFont, program: i32) -> Result<(i32, i32), String> {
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
fn leading_silence_frames(samples: &[f32], channels: usize, sample_rate: u32) -> usize {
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

fn trim_leading_silence_mono(mono: &mut Vec<f32>, sample_rate: u32) {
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

fn calibrate_bank(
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

#[derive(Clone, Copy)]
struct StringVoice {
    channel: i32,
    key: i32,
    pitch: i32,
    link: TabPlaybackLink,
    let_ring: bool,
    bend: f64,
}

struct PitchMotion {
    effect: Option<TabPitchEffect>,
    origin: f64,
    base: f64,
    start: usize,
    duration: usize,
    transition: usize,
    last: f64,
}

impl PitchMotion {
    fn at(&self, frame: usize) -> f64 {
        let frame = frame.saturating_sub(self.start);
        let progress = (frame as f64 / self.duration.max(1) as f64).min(1.0);
        let seconds = frame as f64 / f64::from(SAMPLE_RATE);
        let target = self.base
            + self
                .effect
                .as_ref()
                .map_or(0.0, |effect| pitch_at(effect, progress, seconds));
        if self.transition == 0 {
            return target;
        }
        let blend = (frame as f64 / self.transition as f64).min(1.0);
        self.origin + (target - self.origin) * blend
    }
}

fn bend(synth: &mut Synthesizer, channel: i32, semitones: f64) {
    let value = (8192.0 + semitones * 8192.0 / f64::from(BEND_RANGE))
        .round()
        .clamp(0.0, 16383.0) as i32;
    synth.process_midi_message(channel, 0xE0, value & 127, value >> 7);
}

fn release(synth: &mut Synthesizer, voice: &mut Option<StringVoice>, fast_damp: bool) {
    if let Some(voice) = voice.take() {
        if fast_damp {
            // CC11 expression drop for crisp palm-mute / rest / dead-string damping.
            synth.process_midi_message(voice.channel, 0xB0, 11, 0);
        }
        synth.note_off(voice.channel, voice.key);
    }
}

fn allocate_channel(cursor: &mut usize, voices: &[Option<StringVoice>; 6]) -> i32 {
    for _ in 0..MELODY_CHANNELS.len() {
        let candidate = MELODY_CHANNELS[*cursor % MELODY_CHANNELS.len()];
        *cursor = (*cursor + 1) % MELODY_CHANNELS.len();
        if !voices.iter().any(|voice| voice.is_some_and(|v| v.channel == candidate)) {
            return candidate;
        }
    }
    let fallback = MELODY_CHANNELS[*cursor % MELODY_CHANNELS.len()];
    *cursor = (*cursor + 1) % MELODY_CHANNELS.len();
    fallback
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Hash)]
pub enum GuitarTone {
    #[default]
    Steel,
    Nylon,
    Electric,
    Overdrive,
}

impl GuitarTone {
    fn slot(self) -> usize {
        match self { Self::Steel => 0, Self::Nylon => 1, Self::Electric => 2, Self::Overdrive => 3 }
    }

    fn program(self, custom: bool) -> i32 {
        match self {
            Self::Steel => 25,
            Self::Nylon => 24,
            Self::Electric => 27,
            Self::Overdrive => if custom { 29 } else { 27 },
        }
    }

    fn bank(self) -> Result<(Arc<SoundFont>, i32, bool, ToneCalibration), String> {
        static STEEL: Bank = OnceLock::new();
        static NYLON: Bank = OnceLock::new();
        static ELECTRIC: Bank = OnceLock::new();
        static STEEL_GAIN: GainCache = OnceLock::new();
        static NYLON_GAIN: GainCache = OnceLock::new();
        static ELECTRIC_GAIN: GainCache = OnceLock::new();
        static OVERDRIVE_GAIN: GainCache = OnceLock::new();
        let (cache, gain_cache, bytes): (&Bank, &GainCache, &[u8]) = match self {
            Self::Steel => (
                &STEEL,
                &STEEL_GAIN,
                include_bytes!("../../../assets/SoundFonts/guitar_acoustic.sf2"),
            ),
            Self::Nylon => (
                &NYLON,
                &NYLON_GAIN,
                include_bytes!("../../../assets/SoundFonts/guitar_nylon.sf2"),
            ),
            Self::Electric => (
                &ELECTRIC,
                &ELECTRIC_GAIN,
                include_bytes!("../../../assets/SoundFonts/guitar_electric_clean.sf2"),
            ),
            Self::Overdrive => (
                &ELECTRIC,
                &OVERDRIVE_GAIN,
                include_bytes!("../../../assets/SoundFonts/guitar_electric_clean.sf2"),
            ),
        };
        if let Some((font, calibration)) = &OVERRIDES.read().map_err(|_| "音色槽暂不可用。")?[self.slot()] {
            return Ok((Arc::clone(&font.0), self.program(true), true, *calibration));
        }
        let program = self.program(false);
        let bank = cache
            .get_or_init(|| {
                SoundFont::new(&mut Cursor::new(bytes))
                    .map(Arc::new)
                    .map_err(|error| error.to_string())
            })
            .as_ref()
            .map(Arc::clone)
            .map_err(Clone::clone)?;
        let calibration = *gain_cache.get_or_init(|| {
            calibrate_bank(&bank, program, self, false).unwrap_or(ToneCalibration {
                chord_studio_on: 1.0,
                chord_studio_off: 1.0,
                note_studio_on: 1.0,
                note_studio_off: 1.0,
            })
        });
        Ok((bank, program, false, calibration))
    }
}

pub(super) fn render_tab_preview(
    steps: impl IntoIterator<Item = TabPlaybackStep>,
    bpm: f64,
    tone: GuitarTone,
) -> Result<PreparedTrack, String> {
    render_tab(steps, bpm, tone, None)?.ok_or_else(|| "当前谱段没有可试听的音符。".into())
}

/// The window lies on the effective-tempo synthesis timeline, not the audio file's.
/// Retain only that slice plus a short cabinet/room warmup. Voices and pitch state
/// before the retained samples still advance so a tie can cross the loop in-point.
pub(super) fn render_tab_window(
    steps: impl IntoIterator<Item = TabPlaybackStep>,
    bpm: f64,
    tone: GuitarTone,
    start: f64,
    end: f64,
) -> Result<Option<PreparedTrack>, String> {
    if end <= 0.0 { return Ok(None); }
    let rate = f64::from(SAMPLE_RATE);
    // Include both endpoints needed by the mixer's linear interpolation even
    // when the source/sample clock rounds the boundary to a neighboring frame.
    let first = ((start.max(0.0) * rate).floor() as usize).saturating_sub(1);
    let end = ((end * rate).ceil() as usize).saturating_add(1);
    render_tab(steps, bpm, tone, Some(first..end))
}

fn render_tab(
    steps: impl IntoIterator<Item = TabPlaybackStep>,
    bpm: f64,
    tone: GuitarTone,
    window: Option<std::ops::Range<usize>>,
) -> Result<Option<PreparedTrack>, String> {
    if !(12.0..=360.0).contains(&bpm) {
        return Err("六线谱试听速度超出范围。".into());
    }
    let (bank, program, custom, calibration) = tone.bank()?;
    let (bank_number, patch_number) = select_preset(&bank, program)?;
    let settings = SynthesizerSettings::new(SAMPLE_RATE as i32);
    let mut synth = Synthesizer::new(&bank, &settings).map_err(|error| error.to_string())?;
    let mut voices: [Option<StringVoice>; 6] = [None; 6];
    let mut channel_cursor = 0usize;
    for channel in MELODY_CHANNELS {
        synth.process_midi_message(channel, 0xB0, 0, bank_number);
        synth.process_midi_message(channel, 0xC0, patch_number, 0);
        synth.process_midi_message(channel, 0xB0, 11, 127);
        for (controller, value) in [(101, 0), (100, 0), (6, BEND_RANGE), (38, 0)] {
            synth.process_midi_message(channel, 0xB0, controller, value);
        }
    }
    let mut pcm = Vec::new();
    let mut left = [0.0; 1024];
    let mut right = [0.0; 1024];
    let mut elapsed = 0.0;
    let mut timeline = 0;
    let mut has_notes = false;
    let mut synth_started = false;
    let mut clipped_end = false;
    let mut strikes = Vec::new();
    let first = window.as_ref().map_or(0, |range| range.start);
    let last = window.as_ref().map_or(usize::MAX, |range| range.end);
    let retained_start = first.saturating_sub(SAMPLE_RATE as usize * 3);
    for step in steps {
        if timeline >= last {
            clipped_end = true;
            break;
        }
        let beats = step.quarter_beats;
        elapsed += beats * 60.0 / bpm;
        if !beats.is_finite() || beats <= 0.0 || !elapsed.is_finite() {
            return Err("六线谱试听时值无效。".into());
        }
        let step_start = timeline;
        timeline = (elapsed * f64::from(SAMPLE_RATE)).round() as usize;
        let step_end = timeline.min(last);
        let max_window_frames = SAMPLE_RATE as usize * 1_200;
        if (window.is_none() && elapsed > 600.0) || step_end.saturating_sub(first) > max_window_frames {
            return Err(if window.is_some() {
                "六线谱试听时段超过 20 分钟。".into()
            } else {
                "六线谱试听时段超过 10 分钟。".into()
            });
        }
        let frames = timeline - step_start;
        if frames == 0 { continue; }
        if step.strike != TabStrike::None && step_start.saturating_add(SAMPLE_RATE as usize / 10) > retained_start {
            strikes.push((step_start, step.strike));
        }
        has_notes |= !step.notes.is_empty() || step.strike != TabStrike::None;
        if window.is_some() && !synth_started {
            if step.notes.is_empty() {
                // No voices or synth history yet. Remember the silent beat space
                // without spending minutes rendering an empty intro at half speed.
                pcm.resize(pcm.len() + 2 * step_end.saturating_sub(step_start.max(retained_start)), 0.0);
                continue;
            }
            // Preserve alignment of MIDI events to the synth's internal blocks.
            let phase = step_start % settings.block_size;
            synth.render(&mut left[..phase], &mut right[..phase]);
            synth_started = true;
        }
        for (string, voice) in voices.iter_mut().enumerate() {
            let hard_stop = step.is_rest
                || step.strike == TabStrike::Mute
                || step.dead_strings & (1 << string) != 0;
            if hard_stop
                || voice.is_some_and(|voice| !voice.let_ring && voice.link == TabPlaybackLink::None)
            {
                release(&mut synth, voice, hard_stop);
            }
        }
        let mut render = |synth: &mut Synthesizer,
                          motions: &mut [Option<(i32, PitchMotion)>; 6],
                          mut frame: usize,
                          end: usize| {
            let block = if motions.iter().any(Option::is_some) {
                64
            } else {
                left.len()
            };
            let end = end.min(step_end - step_start);
            while frame < end {
                for motion in motions.iter_mut().flatten() {
                    let pitch = motion.1.at(frame);
                    if pitch != motion.1.last {
                        bend(synth, motion.0, pitch);
                        motion.1.last = pitch;
                    }
                }
                let chunk = (end - frame).min(block);
                synth.render(&mut left[..chunk], &mut right[..chunk]);
                let skip = retained_start.saturating_sub(step_start + frame).min(chunk);
                pcm.extend(
                    left[skip..chunk]
                        .iter()
                        .zip(&right[skip..chunk])
                        .flat_map(|(&l, &r)| [l, r]),
                );
                frame += chunk;
            }
        };
        let sample_rate = SAMPLE_RATE as usize;
        let damped = step.palm_mute || step.strike == TabStrike::Mute;
        let gate = if damped {
            (frames * 58 / 100)
                .clamp(sample_rate * 95 / 1000, sample_rate * 160 / 1000)
                .min(frames)
        } else {
            frames
        };
        let interval = (usize::from(step.strum_interval_ms) * sample_rate / 1000)
            .min(gate / step.notes.len().max(1));
        let velocity = if step.accent { 114 } else { 90 };
        let mut rendered = 0;
        let mut motions = std::array::from_fn(|_| None);
        let mut muted_strings = [false; 6];
        for (index, note) in step.notes.into_iter().enumerate() {
            let string = usize::from(note.string);
            if string >= voices.len() {
                return Err("六线谱试听弦号无效。".into());
            }
            muted_strings[string] = damped;
            if index > 0 && interval > 0 {
                render(&mut synth, &mut motions, rendered, rendered + interval);
                rendered += interval;
            }
            let velocity = if interval == 0 {
                velocity
            } else {
                velocity - index as i32 * 2
            };
            let pitch = i32::from(note.pitch);
            let mut key = pitch;
            let channel;
            let initial_bend;
            let mut transition = 0;
            match voices[string] {
                Some(active) if active.link == TabPlaybackLink::Tie && active.pitch == pitch => {
                    channel = active.channel;
                    key = active.key;
                    initial_bend = active.bend;
                }
                Some(active)
                    if note.grace.is_none() && matches!(
                        active.link,
                        TabPlaybackLink::Slide
                            | TabPlaybackLink::HammerOn
                            | TabPlaybackLink::PullOff
                    ) && (pitch - active.key).abs() <= BEND_RANGE =>
                {
                    channel = active.channel;
                    key = active.key;
                    initial_bend = active.bend;
                    let ms = if active.link == TabPlaybackLink::Slide {
                        70
                    } else {
                        10
                    };
                    transition = (sample_rate * ms / 1000).min((gate - rendered) / 2).max(1);
                }
                _ => {
                    release(&mut synth, &mut voices[string], false);
                    channel = allocate_channel(&mut channel_cursor, &voices);
                    if let Some((grace, link)) = note.grace {
                        initial_bend = f64::from((i32::from(grace) - pitch).clamp(-BEND_RANGE, BEND_RANGE));
                        let milliseconds = match link {
                            TabPlaybackLink::HammerOn | TabPlaybackLink::PullOff => 18,
                            TabPlaybackLink::Tie => 32,
                            _ => 65,
                        };
                        transition = (sample_rate * milliseconds / 1000).min((gate - rendered) / 2).max(1);
                    } else {
                        initial_bend = note.pitch_effect.as_ref().map_or(0.0, |effect| pitch_at(effect, 0.0, 0.0));
                    }
                    synth.process_midi_message(channel, 0xB0, 11, 127);
                    bend(&mut synth, channel, initial_bend);
                    synth.note_on(channel, pitch, velocity.max(1));
                }
            }
            if transition > 0 || note.pitch_effect.is_some() {
                motions[string] = Some((channel, PitchMotion {
                    effect: note.pitch_effect,
                    start: rendered,
                    duration: gate - rendered,
                    base: f64::from(pitch - key),
                    origin: initial_bend,
                    transition,
                    last: initial_bend,
                }));
            }
            voices[string] = Some(StringVoice {
                channel,
                key,
                pitch,
                link: note.link_to_next,
                let_ring: step.let_ring,
                bend: initial_bend,
            });
        }
        render(&mut synth, &mut motions, rendered, gate);
        for (string, voice) in voices.iter_mut().enumerate() {
            if muted_strings[string] {
                release(&mut synth, voice, true);
                motions[string] = None;
            } else if let Some((_, motion)) = &motions[string]
                && let Some(voice) = voice
            {
                voice.bend = motion.last;
            }
        }
        if gate < frames {
            render(&mut synth, &mut motions, gate, frames);
        }
    }
    clipped_end |= timeline > last;
    let trim = (first - retained_start) * 2;
    if !has_notes || pcm.len() <= trim {
        return Ok(None);
    }
    let studio = crate::tone_shape::studio_tone();
    crate::tone_shape::shape(&mut pcm, SAMPLE_RATE, tone, custom, studio);
    let tone_gain = calibration.chord_gain(studio);
    if (tone_gain - 1.0).abs() > 1e-4 {
        for sample in &mut pcm {
            *sample *= tone_gain;
        }
    }
    // Keep tablature body strikes and mute cues dry; include any tail crossing
    // the retained start, with the original strike time as the noise seed.
    for (frame, strike) in strikes {
        mix_strike(&mut pcm, retained_start, frame, SAMPLE_RATE, strike);
    }
    for sample in &mut pcm[trim..] {
        *sample = soft_limit(*sample);
    }
    // Only fade at the true score end, never at an artificial A–B cut.
    if !clipped_end {
        let fade = pcm.len().min(SAMPLE_RATE as usize / 50);
        for (index, sample) in pcm.rchunks_exact_mut(2).take(fade / 2).enumerate() {
            let gain = (index * 2) as f32 / fade as f32;
            sample.iter_mut().for_each(|value| *value *= gain);
        }
    }
    if trim > 0 { pcm.drain(..trim); }
    Ok(Some(PreparedTrack {
        tab_mix: None,
        channels: NonZeroU16::new(2).unwrap(),
        sample_rate: NonZeroU32::new(SAMPLE_RATE).unwrap(),
        samples: Arc::from(pcm),
        start_seconds: first as f64 / f64::from(SAMPLE_RATE),
        end_seconds: if clipped_end { last as f64 / f64::from(SAMPLE_RATE) } else { elapsed },
        clipped_end,
    }))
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

#[cfg(test)]
mod tests {
    use super::*;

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
        let nylon = include_bytes!("../../../assets/SoundFonts/guitar_nylon.sf2");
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
            include_bytes!("../../../assets/SoundFonts/guitar_acoustic.sf2").as_slice(),
            include_bytes!("../../../assets/SoundFonts/guitar_nylon.sf2").as_slice(),
            include_bytes!("../../../assets/SoundFonts/guitar_electric_clean.sf2").as_slice(),
        ] {
            CustomSoundFont::parse(bank).expect("bundled SF2 should pass pre-validation");
        }
        assert_eq!(soft_limit(f32::NAN), 0.0);
        assert_eq!(soft_limit(f32::INFINITY), 0.0);
        // Crafted RIFF/sfbk with missing pdta/sdta chunks must be rejected before rustysynth.
        let mut bad = b"RIFF\x04\x00\x00\x00sfbk".to_vec();
        assert!(CustomSoundFont::parse(&bad).is_err());
        // Corrupt a valid bank's shdr sample rate / non-monotonic index check via truncated pdta.
        bad = include_bytes!("../../../assets/SoundFonts/guitar_nylon.sf2").to_vec();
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
}
