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
use stringnote_score::{TabPlaybackLink, TabPlaybackStep, TabStrike};

mod calibration;
mod validate;
mod voice;
#[cfg(test)]
mod tests;

pub use calibration::render_guitar_note_samples;
pub(crate) use calibration::soft_limit;
pub use validate::{CustomSoundFont, MAX_CUSTOM_SOUNDFONT_BYTES};
use calibration::{ToneCalibration, calibrate_bank, select_preset};
#[cfg(test)]
use calibration::k_weighted_rms;
use voice::{PitchMotion, StringVoice, allocate_channel, bend, release};

pub(super) const SAMPLE_RATE: u32 = 48_000;
pub(super) const BEND_RANGE: i32 = 12;
/// 15 isolated MIDI melody channels (skipping GM percussion channel 9).
pub(super) const MELODY_CHANNELS: [i32; 15] = [0, 1, 2, 3, 4, 5, 6, 7, 8, 10, 11, 12, 13, 14, 15];
type Bank = OnceLock<Result<Arc<SoundFont>, String>>;
type GainCache = OnceLock<ToneCalibration>;

static OVERRIDES: RwLock<[Option<(CustomSoundFont, ToneCalibration)>; 4]> =
    RwLock::new([None, None, None, None]);
static CUSTOM_SOUNDFONT_VERSION: AtomicU64 = AtomicU64::new(0);

pub fn custom_soundfont_version() -> u64 {
    CUSTOM_SOUNDFONT_VERSION.load(Ordering::Acquire)
}

#[derive(Clone)]
pub struct PreparedCustomSoundFont(CustomSoundFont, ToneCalibration);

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
