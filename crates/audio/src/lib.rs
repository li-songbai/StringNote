use rodio::{DeviceSinkBuilder, MixerDeviceSink, Player, Source, buffer::SamplesBuffer};
use std::{
    num::{NonZeroU16, NonZeroU32},
    sync::{
        Arc, Mutex, OnceLock,
        atomic::{AtomicBool, AtomicU32, AtomicU64, Ordering},
    },
    time::Duration,
};

mod backing_stream;
pub mod dsp;
mod practice_mix;
mod soundfont;
mod tone_preview;
mod tone_shape;
mod tab_expression;
mod playback;
mod tab_loop;
pub use backing_stream::Track;
#[cfg(any(test, feature = "test-support"))]
pub use backing_stream::active_backing_streams;
pub use dsp::{
    AmpMode, DelaySubdivision, ImpulseResponse, MAX_IR_BYTES, MAX_IR_SECONDS, MAX_NAM_BYTES,
    NamMetadata, ParsedNamModel, PerformanceSpec, PreparedDspAssets, PreparedLegacyShaper,
    SourceTrait, SustainMode,
    ToneAmp, ToneCabinetIr, ToneCompressor, ToneDspAssets, ToneDspConfig, ToneDspProcessor, ToneEq,
    ToneMacro, ToneModulation, TonePresetSpec, ToneReverb, ToneSourceRef, builtin_ir,
    builtin_presets, classic_preset_id_for, default_preset_id_for, parse_nam_bytes, parse_wav_ir,
};
pub use rustysynth::SoundFont;
pub use soundfont::{
    CustomSoundFont, GuitarTone, MAX_CUSTOM_SOUNDFONT_BYTES, MAX_RESOLVED_TONE_CACHE,
    PreparedCustomSoundFont, ResolvedTone, Sf2PresetInfo, ToneCalibration, ToneExistsFn,
    ToneResolverFn, apply_prepared_custom_soundfont, build_resolved_tone,
    build_resolved_tone_uncalibrated, builtin_soundfont, clear_registered_presets,
    custom_soundfont_version, gain_for_k_rms, inspect_soundfont, invalidate_resolved_preset,
    k_weighted_rms, match_chord_loudness_gain, prepare_custom_soundfont, register_resolved_preset,
    render_guitar_note_samples, render_guitar_note_samples_for_key,
    render_guitar_note_samples_resolved, render_tab_dry_pcm, render_tab_resolved,
    resolve_guitar_tone, resolve_tone_key, select_preset, set_category_default_preset,
    set_custom_soundfont, set_tone_exists_fn, set_tone_resolver, tone_key_exists,
    tone_registry_version, unregister_preset,
};
pub use tone_preview::{AbMode, LiveToneControl, LiveToneSession, ParamsVersionKey, Stage1Commit};
pub use tone_shape::{set_studio_tone, studio_tone};

pub struct PreparedTrack {
    pub(crate) tab_mix: Option<practice_mix::TabMix>,
    pub(crate) channels: NonZeroU16,
    pub(crate) sample_rate: NonZeroU32,
    pub(crate) samples: Arc<[f32]>,
    pub(crate) start_seconds: f64,
    pub(crate) end_seconds: f64,
    pub(crate) clipped_end: bool,
}

impl PreparedTrack {
    /// Shares the rendered guitar PCM buffer without cloning sample data,
    /// resetting any runtime click mix so callers can attach fresh click gains.
    pub fn share_audio_only(&self) -> Self {
        Self {
            tab_mix: None,
            channels: self.channels,
            sample_rate: self.sample_rate,
            samples: Arc::clone(&self.samples),
            start_seconds: self.start_seconds,
            end_seconds: self.end_seconds,
            clipped_end: self.clipped_end,
        }
    }

    pub fn byte_len(&self) -> usize {
        self.samples.len().saturating_mul(std::mem::size_of::<f32>())
    }

    /// Returns true if this rendered track covers all samples needed to mix `[start, end]`
    /// on the effective-tempo synthesis timeline.
    pub fn covers_window(&self, start: f64, end: f64) -> bool {
        if end <= 0.0 {
            return true;
        }
        let rate = f64::from(self.sample_rate.get());
        let first_needed = ((start.max(0.0) * rate).floor() as usize).saturating_sub(1);
        let last_needed = ((end * rate).ceil() as usize).saturating_add(1);
        let have_first = (self.start_seconds * rate).round() as usize;
        let have_last = (self.end_seconds * rate).round() as usize;
        have_first <= first_needed && (!self.clipped_end || have_last >= last_needed)
    }
}

#[derive(Clone, Copy)]
pub(crate) struct PlaybackClock {
    pub(crate) start: f64,
    pub(crate) end: f64,
    pub(crate) output_duration: f64,
    pub(crate) looping: bool,
}

impl PlaybackClock {
    pub(crate) fn output_position(self, source_position: f64) -> Option<Duration> {
        if !source_position.is_finite() || !(self.start..self.end).contains(&source_position) {
            return None;
        }
        let fraction = (source_position - self.start) / (self.end - self.start);
        Some(Duration::from_secs_f64(fraction * self.output_duration))
    }

    pub(crate) fn source_position(self, output_position: f64) -> f64 {
        let progress = output_position / self.output_duration;
        let fraction = if self.looping {
            progress.fract()
        } else {
            progress.min(1.0)
        };
        self.start + (self.end - self.start) * fraction
    }
}

pub struct Playback {
    pub(crate) player: Player,
    pub(crate) backing_gain: Option<Arc<AtomicU32>>,
    pub(crate) backing_click_gain: Option<Arc<AtomicU32>>,
    pub(crate) clock: PlaybackClock,
    pub(crate) position_offset_nanos: Arc<AtomicU64>,
    pub(crate) count_in_seconds: f64,
    pub(crate) tab_loop: Option<tab_loop::TabLoopControl>,
}

#[derive(Default)]
pub struct AudioOutput {
    sink: Mutex<Option<MixerDeviceSink>>,
    muted: Arc<AtomicBool>,
    #[cfg(feature = "test-support")]
    outputs: Option<std::sync::mpsc::Sender<rodio::queue::SourcesQueueOutput>>,
    #[cfg(any(test, feature = "test-support"))]
    pub(crate) backing_streams: Arc<std::sync::atomic::AtomicUsize>,
}

pub struct Metronome(Player);

impl Metronome {
    pub fn set_volume(&self, volume: f32) -> Result<(), String> {
        validate_volume(volume)?;
        self.0.set_volume(volume);
        Ok(())
    }
}

impl AudioOutput {
    /// An audio output driven by the test consuming samples rather than by an OS device.
    #[cfg(feature = "test-support")]
    #[doc(hidden)]
    pub fn in_memory() -> (Self, std::sync::mpsc::Receiver<rodio::queue::SourcesQueueOutput>) {
        let (outputs, samples) = std::sync::mpsc::channel();
        (
            Self {
                sink: Mutex::default(),
                muted: Arc::default(),
                outputs: Some(outputs),
                backing_streams: Arc::default(),
            },
            samples,
        )
    }

    /// Number of active backing decode threads owned by this specific `AudioOutput`.
    #[cfg(any(test, feature = "test-support"))]
    #[doc(hidden)]
    pub fn active_backing_streams(&self) -> usize {
        self.backing_streams.load(Ordering::Acquire)
    }

    pub(crate) fn player(&self) -> Result<Player, String> {
        #[cfg(feature = "test-support")]
        if let Some(outputs) = &self.outputs {
            let (player, samples) = Player::new();
            outputs.send(samples).map_err(|error| error.to_string())?;
            return Ok(player);
        }
        let mut output = self.sink.lock().map_err(|error| error.to_string())?;
        if output.is_none() {
            *output =
                Some(DeviceSinkBuilder::open_default_sink().map_err(|error| error.to_string())?);
        }
        Ok(Player::connect_new(output.as_ref().unwrap().mixer()))
    }

    pub fn warmup(&self) -> Result<(), String> {
        #[cfg(feature = "test-support")]
        if self.outputs.is_some() {
            return Ok(());
        }
        let mut output = self.sink.lock().map_err(|error| error.to_string())?;
        if output.is_none() {
            *output =
                Some(DeviceSinkBuilder::open_default_sink().map_err(|error| error.to_string())?);
        }
        Ok(())
    }

    /// Release the underlying OS mixer sink when callers have verified all audio sources are idle.
    /// Subsequent playback lazily reopens the default output device.
    pub fn release_device(&self) {
        if let Ok(mut output) = self.sink.lock() {
            *output = None;
        }
    }

    pub fn has_open_device(&self) -> bool {
        self.sink
            .lock()
            .map(|output| output.is_some())
            .unwrap_or(false)
    }

    pub fn toggle_mute(&self) -> bool { !self.muted.fetch_xor(true, Ordering::AcqRel) }

    pub fn is_muted(&self) -> bool { self.muted.load(Ordering::Acquire) }

    pub(crate) fn mute_gate<S: Source>(&self, source: S) -> impl Source<Item = f32> + use<S> {
        let muted = Arc::clone(&self.muted);
        source.amplify(if muted.load(Ordering::Acquire) { 0.0 } else { 1.0 })
            .periodic_access(Duration::from_millis(5), move |source| {
                source.set_factor(if muted.load(Ordering::Acquire) { 0.0 } else { 1.0 });
            })
    }

    pub fn metronome(&self, bpm: i32, beats: u8, volume: f32) -> Result<Metronome, String> {
        if !(30..=240).contains(&bpm) || !matches!(beats, 2 | 3 | 4 | 6) {
            return Err("节拍器须使用 30–240 BPM 及 2、3、4 或 6 拍。".into());
        }
        validate_volume(volume)?;
        let rate = 32_000;
        let samples = practice_mix::metronome_measure(rate, bpm, beats);
        let player = self.player()?;
        player.set_volume(volume);
        player.append(self.mute_gate(
            SamplesBuffer::new(
                NonZeroU16::new(1).unwrap(),
                NonZeroU32::new(rate).unwrap(),
                samples,
            )
            .repeat_infinite(),
        ));
        Ok(Metronome(player))
    }
}

#[derive(Clone)]
pub struct TabClick {
    pub meters: Vec<(u8, u8)>,
    pub guitar_gain: Arc<AtomicU32>,
    pub click_gain: Arc<AtomicU32>,
}

pub type SharedGuideSlot = Arc<OnceLock<Arc<PreparedTrack>>>;

pub enum BackingGuideInput {
    Steps(Vec<stringnote_score::TabPlaybackStep>, GuitarTone, Arc<AtomicU32>),
    Prepared(SharedGuideSlot, Arc<AtomicU32>),
}

pub struct BackingSync {
    pub bpm: i32,
    pub offset: f64,
    pub click: Option<(u8, f32)>,
    pub guide: Option<BackingGuideInput>,
}

pub fn render_backing_guide_window(
    steps: Vec<stringnote_score::TabPlaybackStep>,
    bpm: i32,
    offset: f64,
    speed: f32,
    range: (f64, f64),
    tone: GuitarTone,
) -> Result<Option<Arc<PreparedTrack>>, String> {
    render_backing_guide_window_for_key(steps, bpm, offset, speed, range, tone.as_str())
}

pub fn render_backing_guide_window_for_key(
    steps: Vec<stringnote_score::TabPlaybackStep>,
    bpm: i32,
    offset: f64,
    speed: f32,
    range: (f64, f64),
    tone_key: &str,
) -> Result<Option<Arc<PreparedTrack>>, String> {
    if !steps.iter().any(|step| !step.notes.is_empty() || step.strike != stringnote_score::TabStrike::None) {
        return Ok(None);
    }
    let speed = f64::from(speed);
    let effective_bpm = f64::from(bpm) * speed;
    soundfont::render_tab_window_for_key(
        steps,
        effective_bpm,
        tone_key,
        (range.0 - offset) / speed,
        (range.1 - offset) / speed,
    )
    .map(|opt| opt.map(Arc::new))
}

pub(crate) fn atomic_gain<S: Source>(source: S, gain: Arc<AtomicU32>) -> impl Source<Item = f32> + use<S> {
    let initial = f32::from_bits(gain.load(Ordering::Relaxed));
    source
        .amplify(initial)
        .periodic_access(Duration::from_millis(5), move |source| {
            source.set_factor(f32::from_bits(gain.load(Ordering::Relaxed)));
        })
}

pub(crate) fn render_backing_guide(
    steps: Vec<stringnote_score::TabPlaybackStep>,
    bpm: i32,
    offset: f64,
    speed: f32,
    clock: PlaybackClock,
    tone: GuitarTone,
) -> Result<Option<PreparedTrack>, String> {
    if !steps.iter().any(|step| !step.notes.is_empty() || step.strike != stringnote_score::TabStrike::None) {
        return Ok(None);
    }
    let speed = f64::from(speed);
    let bpm = f64::from(bpm) * speed;
    soundfont::render_tab_window(
        steps,
        bpm,
        tone,
        (clock.start - offset) / speed,
        (clock.end - offset) / speed,
    )
}


pub(crate) fn validate_volume(volume: f32) -> Result<(), String> {
    if (0.0..=1.0).contains(&volume) {
        Ok(())
    } else {
        Err("伴奏音量须在 0% 至 100% 之间。".into())
    }
}

#[cfg(test)]
mod tests;
