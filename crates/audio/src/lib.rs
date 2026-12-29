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
mod practice_mix;
mod soundfont;
mod tone_shape;
mod tab_expression;
mod tab_loop;
pub use backing_stream::Track;
#[cfg(any(test, feature = "test-support"))]
pub use backing_stream::active_backing_streams;
pub use soundfont::{
    CustomSoundFont, GuitarTone, MAX_CUSTOM_SOUNDFONT_BYTES, PreparedCustomSoundFont,
    apply_prepared_custom_soundfont, custom_soundfont_version, prepare_custom_soundfont,
    render_guitar_note_samples, set_custom_soundfont,
};
pub use tone_shape::{set_studio_tone, studio_tone};

pub struct PreparedTrack {
    tab_mix: Option<practice_mix::TabMix>,
    channels: NonZeroU16,
    sample_rate: NonZeroU32,
    samples: Arc<[f32]>,
    start_seconds: f64,
    end_seconds: f64,
    clipped_end: bool,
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
struct PlaybackClock {
    start: f64,
    end: f64,
    output_duration: f64,
    looping: bool,
}

impl PlaybackClock {
    fn output_position(self, source_position: f64) -> Option<Duration> {
        if !source_position.is_finite() || !(self.start..self.end).contains(&source_position) {
            return None;
        }
        let fraction = (source_position - self.start) / (self.end - self.start);
        Some(Duration::from_secs_f64(fraction * self.output_duration))
    }

    fn source_position(self, output_position: f64) -> f64 {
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
    player: Player,
    backing_gain: Option<Arc<AtomicU32>>,
    backing_click_gain: Option<Arc<AtomicU32>>,
    clock: PlaybackClock,
    position_offset_nanos: Arc<AtomicU64>,
    count_in_seconds: f64,
    tab_loop: Option<tab_loop::TabLoopControl>,
}

#[derive(Default)]
pub struct AudioOutput {
    sink: Mutex<Option<MixerDeviceSink>>,
    muted: Arc<AtomicBool>,
    #[cfg(feature = "test-support")]
    outputs: Option<std::sync::mpsc::Sender<rodio::queue::SourcesQueueOutput>>,
    #[cfg(any(test, feature = "test-support"))]
    backing_streams: Arc<std::sync::atomic::AtomicUsize>,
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

    fn player(&self) -> Result<Player, String> {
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

    fn mute_gate<S: Source>(&self, source: S) -> impl Source<Item = f32> + use<S> {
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
    if !steps.iter().any(|step| !step.notes.is_empty() || step.strike != stringnote_score::TabStrike::None) {
        return Ok(None);
    }
    let speed = f64::from(speed);
    let effective_bpm = f64::from(bpm) * speed;
    soundfont::render_tab_window(
        steps,
        effective_bpm,
        tone,
        (range.0 - offset) / speed,
        (range.1 - offset) / speed,
    )
    .map(|opt| opt.map(Arc::new))
}

fn atomic_gain<S: Source>(source: S, gain: Arc<AtomicU32>) -> impl Source<Item = f32> + use<S> {
    let initial = f32::from_bits(gain.load(Ordering::Relaxed));
    source
        .amplify(initial)
        .periodic_access(Duration::from_millis(5), move |source| {
            source.set_factor(f32::from_bits(gain.load(Ordering::Relaxed)));
        })
}

fn render_backing_guide(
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

impl Playback {
    pub fn start_backing(
        output: &AudioOutput,
        track: &Track,
        speed: f32,
        range: Option<(f64, f64)>,
        volume: f32,
        sync: Option<BackingSync>,
        paused: bool,
    ) -> Result<Self, String> {
        Self::start_backing_at(output, track, speed, range, None, volume, sync, paused)
            .map(|(playback, _)| playback)
    }

    #[allow(clippy::too_many_arguments)]
    pub fn start_backing_at(
        output: &AudioOutput,
        track: &Track,
        speed: f32,
        range: Option<(f64, f64)>,
        initial_position: Option<f64>,
        volume: f32,
        sync: Option<BackingSync>,
        paused: bool,
    ) -> Result<(Self, f64), String> {
        validate_volume(volume)?;
        let (mut source, position_offset_nanos, started_position) = track.prepare_at(
            speed,
            range,
            initial_position,
            #[cfg(any(test, feature = "test-support"))]
            Some(Arc::clone(&output.backing_streams)),
        )?;
        let clock = source.clock();
        let backing_gain = Arc::new(AtomicU32::new(volume.to_bits()));
        let mut mix = practice_mix::BackingMix {
            backing_gain: Arc::clone(&backing_gain),
            sync_offset: 0.0,
            bpm: 80,
            click: None,
            guide: None,
        };
        let mut backing_click_gain = None;
        if let Some(sync) = sync {
            if !(24..=240).contains(&sync.bpm) || !(-600.0..=36000.0).contains(&sync.offset) {
                return Err("同步需要有效的基准 BPM 和同步偏移。".into());
            }
            mix.bpm = sync.bpm;
            mix.sync_offset = sync.offset;
            if let Some((beats, gain)) = sync.click {
                validate_volume(gain)?;
                if !matches!(beats, 2 | 3 | 4 | 6) {
                    return Err("跟拍节拍器只支持 2、3、4 或 6 拍。".into());
                }
                let level = Arc::new(AtomicU32::new(gain.to_bits()));
                mix.click = Some((practice_mix::ClickTrack::new(source.sample_rate().get(), beats, 1.0), Arc::clone(&level)));
                backing_click_gain = Some(level);
            }
            if let Some(guide) = sync.guide {
                match guide {
                    BackingGuideInput::Steps(steps, tone, gain) => {
                        validate_volume(f32::from_bits(gain.load(Ordering::Relaxed)))?;
                        mix.guide = render_backing_guide(steps, sync.bpm, sync.offset, speed, clock, tone)?
                            .map(|guide| {
                                let slot = Arc::new(OnceLock::new());
                                let _ = slot.set(Arc::new(guide));
                                (slot, gain)
                            });
                    }
                    BackingGuideInput::Prepared(slot, gain) => {
                        validate_volume(f32::from_bits(gain.load(Ordering::Relaxed)))?;
                        mix.guide = Some((slot, gain));
                    }
                }
            }
        }
        source.set_mix(mix);
        let player = output.player()?;
        if paused {
            player.pause();
        }
        player.append(output.mute_gate(source));
        Ok((
            Self {
                player,
                backing_gain: Some(backing_gain),
                backing_click_gain,
                clock,
                position_offset_nanos,
                count_in_seconds: 0.0,
                tab_loop: None,
            },
            started_position,
        ))
    }

    pub fn preview_tab(
        output: &AudioOutput,
        steps: impl IntoIterator<Item = stringnote_score::TabPlaybackStep>,
        bpm: f64,
        tone: GuitarTone,
        looping: bool,
        count_in: Option<(u8, u8)>,
    ) -> Result<Self, String> {
        Self::start_tab(output, steps, bpm, tone, looping, count_in, false)
    }

    pub fn start_tab(
        output: &AudioOutput,
        steps: impl IntoIterator<Item = stringnote_score::TabPlaybackStep>,
        bpm: f64,
        tone: GuitarTone,
        looping: bool,
        count_in: Option<(u8, u8)>,
        switchable: bool,
    ) -> Result<Self, String> {
        let prepared = Self::prepare_tab(steps, bpm, tone)?;
        Self::start_prepared_tab(output, prepared, bpm, looping, count_in, switchable)
    }

    pub fn start_prepared_tab(
        output: &AudioOutput,
        prepared: PreparedTrack,
        bpm: f64,
        looping: bool,
        count_in: Option<(u8, u8)>,
        switchable: bool,
    ) -> Result<Self, String> {
        Self::start_prepared_tab_with_gains(output, prepared, bpm, looping, count_in, None, None, switchable)
    }

    #[allow(clippy::too_many_arguments)]
    pub fn start_prepared_tab_with_gains(
        output: &AudioOutput,
        prepared: PreparedTrack,
        bpm: f64,
        looping: bool,
        count_in: Option<(u8, u8)>,
        count_in_gain: Option<Arc<AtomicU32>>,
        guitar_gain: Option<Arc<AtomicU32>>,
        switchable: bool,
    ) -> Result<Self, String> {
        Self::create_prepared_tab_with_gains(
            output,
            prepared,
            bpm,
            looping,
            count_in,
            count_in_gain,
            guitar_gain,
            switchable,
            false,
        )
    }

    #[allow(clippy::too_many_arguments)]
    pub fn create_prepared_tab_with_gains(
        output: &AudioOutput,
        prepared: PreparedTrack,
        bpm: f64,
        looping: bool,
        count_in: Option<(u8, u8)>,
        count_in_gain: Option<Arc<AtomicU32>>,
        guitar_gain: Option<Arc<AtomicU32>>,
        switchable: bool,
        paused: bool,
    ) -> Result<Self, String> {
        Self::create_prepared_tab_at(
            output,
            prepared,
            bpm,
            looping,
            count_in,
            count_in_gain,
            guitar_gain,
            switchable,
            None,
            paused,
        )
    }

    #[allow(clippy::too_many_arguments)]
    pub fn create_prepared_tab_at(
        output: &AudioOutput,
        prepared: PreparedTrack,
        bpm: f64,
        looping: bool,
        count_in: Option<(u8, u8)>,
        count_in_gain: Option<Arc<AtomicU32>>,
        guitar_gain: Option<Arc<AtomicU32>>,
        switchable: bool,
        initial_seconds: Option<f64>,
        paused: bool,
    ) -> Result<Self, String> {
        if !(24.0..=240.0).contains(&bpm) {
            return Err("节拍须在 24–240 BPM。".into());
        }
        if let Some(gain) = &count_in_gain {
            validate_volume(f32::from_bits(gain.load(Ordering::Relaxed)))?;
        }
        if let Some(gain) = &guitar_gain {
            validate_volume(f32::from_bits(gain.load(Ordering::Relaxed)))?;
        }
        let initial_seconds = initial_seconds
            .filter(|seconds| !looping && seconds.is_finite() && *seconds > 0.0);
        let count_in = count_in
            .filter(|_| initial_seconds.is_none())
            .filter(|&(beats, unit)| (1..=16).contains(&beats) && matches!(unit, 1 | 2 | 4 | 8 | 16))
            .map(|(beats, unit)| practice_mix::count_in_samples(prepared.sample_rate.get(), bpm, beats, unit));
        let player = output.player()?;
        if paused {
            player.pause();
        }
        Ok(Self::start(
            output,
            player,
            prepared,
            looping,
            count_in,
            count_in_gain,
            guitar_gain,
            switchable,
            initial_seconds,
        ))
    }

    pub fn prepare_tab(
        steps: impl IntoIterator<Item = stringnote_score::TabPlaybackStep>,
        bpm: f64,
        tone: GuitarTone,
    ) -> Result<PreparedTrack, String> {
        if !(24.0..=240.0).contains(&bpm) {
            return Err("节拍须在 24–240 BPM。".into());
        }
        soundfont::render_tab_preview(steps, bpm, tone)
    }

    pub fn attach_tab_click(
        prepared: &mut PreparedTrack,
        steps: &[stringnote_score::TabPlaybackStep],
        bpm: f64,
        click: &TabClick,
    ) -> Result<(), String> {
        validate_volume(f32::from_bits(click.guitar_gain.load(Ordering::Relaxed)))?;
        validate_volume(f32::from_bits(click.click_gain.load(Ordering::Relaxed)))?;
        practice_mix::mix_tab_clicks(prepared, steps, bpm, click);
        Ok(())
    }

    pub fn prepare_tab_with_click(
        steps: &[stringnote_score::TabPlaybackStep],
        bpm: f64,
        tone: GuitarTone,
        click: Option<&TabClick>,
    ) -> Result<PreparedTrack, String> {
        let mut prepared = Self::prepare_tab(steps.iter().cloned(), bpm, tone)?;
        if let Some(click) = click {
            Self::attach_tab_click(&mut prepared, steps, bpm, click)?;
        }
        Ok(prepared)
    }

    #[allow(clippy::too_many_arguments)]
    fn start(
        output: &AudioOutput,
        player: Player,
        prepared: PreparedTrack,
        looping: bool,
        count_in: Option<Vec<f32>>,
        count_in_gain: Option<Arc<AtomicU32>>,
        guitar_gain: Option<Arc<AtomicU32>>,
        switchable: bool,
        initial_seconds: Option<f64>,
    ) -> Self {
        let has_explicit_gains = count_in_gain.is_some() || guitar_gain.is_some();
        player.set_volume(if has_explicit_gains { 1.0 } else { 0.75 });
        let channels = prepared.channels;
        let rate = prepared.sample_rate;
        let has_tab_mix = prepared.tab_mix.is_some();
        let total_frames = prepared.samples.len() / usize::from(channels.get());
        let output_duration = total_frames as f64 / f64::from(rate.get());
        let clock = PlaybackClock {
            start: prepared.start_seconds,
            end: prepared.end_seconds,
            output_duration,
            looping,
        };
        let initial_frame = initial_seconds
            .and_then(|seconds| clock.output_position(seconds))
            .map(|pos| ((pos.as_secs_f64() * f64::from(rate.get())).round() as usize).min(total_frames.saturating_sub(1)))
            .unwrap_or(0);
        let initial_offset_secs = initial_frame as f64 / f64::from(rate.get());
        let position_offset_nanos = Arc::new(AtomicU64::new(
            (initial_offset_secs * 1_000_000_000.0).round() as u64,
        ));
        let (tab_loop, raw_source): (_, Box<dyn Source<Item = f32> + Send>) = {
            let (control, source) = tab_loop::TabLoopControl::new(
                prepared,
                looping,
                initial_frame,
                Arc::clone(&position_offset_nanos),
            );
            ((looping && switchable).then_some(control), Box::new(source))
        };
        let source: Box<dyn Source<Item = f32> + Send> = match (has_tab_mix, guitar_gain) {
            (false, Some(gain)) => Box::new(atomic_gain(raw_source, gain)),
            _ => raw_source,
        };
        let count_in_seconds = if let Some(samples) = count_in {
            let seconds = samples.len() as f64 / f64::from(rate.get());
            let clicks = SamplesBuffer::new(
                channels,
                rate,
                samples.into_iter().flat_map(|sample| {
                    std::iter::repeat_n(sample, usize::from(channels.get()))
                }).collect::<Vec<_>>(),
            );
            let clicks: Box<dyn Source<Item = f32> + Send> = match count_in_gain {
                Some(gain) => Box::new(atomic_gain(clicks, gain)),
                None => Box::new(clicks),
            };
            // One queued source keeps the player's clock continuous across the count-in.
            player.append(output.mute_gate(rodio::source::from_iter([clicks, source])));
            seconds
        } else {
            player.append(output.mute_gate(source));
            0.0
        };
        Self {
            player,
            backing_gain: None,
            backing_click_gain: None,
            clock,
            position_offset_nanos,
            count_in_seconds,
            tab_loop,
        }
    }

    pub fn tab_preview_position(&self) -> Option<f64> {
        self.tab_preview_cursor().map(|(position, _)| position)
    }

    pub fn tab_preview_cursor(&self) -> Option<(f64, u32)> {
        let offset = self.position_offset_nanos.load(Ordering::Acquire) as f64 / 1_000_000_000.0;
        let elapsed = self.player.get_pos().as_secs_f64() + offset - self.count_in_seconds;
        (elapsed >= 0.0).then(|| match &self.tab_loop {
            Some(control) => {
                let (fraction, revision) = control.position(elapsed);
                (self.clock.start + (self.clock.end - self.clock.start) * fraction, revision)
            }
            None => (self.clock.source_position(elapsed), 0),
        })
    }

    pub fn request_tab_loop(&self, revision: u32) -> bool {
        self.tab_loop.as_ref().is_some_and(|control| control.request(revision))
    }

    pub fn queue_tab_loop(&self, revision: u32, track: PreparedTrack) {
        if let Some(control) = &self.tab_loop {
            control.queue(revision, track);
        }
    }

    pub fn tab_count_in_progress(&self) -> Option<f64> {
        let elapsed = self.player.get_pos().as_secs_f64();
        (elapsed < self.count_in_seconds).then_some(elapsed / self.count_in_seconds)
    }

    pub fn position(&self) -> f64 {
        if !self.clock.looping && self.finished() {
            self.clock.end
        } else {
            let offset = self.position_offset_nanos.load(Ordering::Acquire) as f64 / 1_000_000_000.0;
            self.clock
                .source_position(self.player.get_pos().as_secs_f64() + offset)
        }
    }

    pub fn finished(&self) -> bool {
        self.player.empty()
    }

    pub fn set_volume(&self, volume: f32) -> Result<(), String> {
        validate_volume(volume)?;
        if let Some(gain) = &self.backing_gain {
            gain.store(volume.to_bits(), Ordering::Relaxed);
        } else {
            self.player.set_volume(volume);
        }
        Ok(())
    }

    pub fn set_backing_click_gain(&self, volume: f32) -> Result<(), String> {
        validate_volume(volume)?;
        let gain = self.backing_click_gain.as_ref().ok_or("设定有效的伴奏 BPM 和对齐偏移后才能跟拍。")?;
        gain.store(volume.to_bits(), Ordering::Relaxed);
        Ok(())
    }

    pub fn seek(&self, seconds: f64) -> Result<(), String> {
        if self.finished() {
            return Err("播放已结束，请重新播放。".into());
        }
        let position = self
            .clock
            .output_position(seconds)
            .ok_or("跳转位置超出当前播放范围。")?;
        self.player
            .try_seek(position)
            .map_err(|error| error.to_string())
    }

    pub fn is_paused(&self) -> bool {
        self.player.is_paused()
    }

    pub fn set_paused(&self, paused: bool) {
        if paused {
            self.player.pause();
        } else {
            self.player.play();
        }
    }
}

fn validate_volume(volume: f32) -> Result<(), String> {
    if (0.0..=1.0).contains(&volume) {
        Ok(())
    } else {
        Err("伴奏音量须在 0% 至 100% 之间。".into())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn mute_gate_changes_active_audio_without_changing_its_length() {
        let output = AudioOutput::default();
        let source = SamplesBuffer::new(NonZeroU16::new(1).unwrap(), NonZeroU32::new(1000).unwrap(), vec![0.5; 20]);
        let mut active = output.mute_gate(source);
        assert_eq!(active.next(), Some(0.5));
        assert!(output.toggle_mute());
        assert_eq!(active.by_ref().nth(4), Some(0.0));
        assert!(!output.toggle_mute());
        assert_eq!(active.by_ref().nth(4), Some(0.5));
        assert_eq!(active.count(), 9);
    }

    #[test]
    fn tab_loop_clock_excludes_the_one_time_count_in() {
        assert_tab_loop_clock(false);
        assert_tab_loop_clock(true);
    }

    fn assert_tab_loop_clock(switchable: bool) {
        let (player, mut output) = Player::new();
        let prepared = PreparedTrack {
            tab_mix: None,
            channels: NonZeroU16::new(2).unwrap(),
            sample_rate: NonZeroU32::new(48_000).unwrap(),
            samples: Arc::from(vec![-0.5; 4_800]),
            start_seconds: 0.0,
            end_seconds: 0.05,
            clipped_end: false,
        };
        let playback = Playback::start(
            &AudioOutput::default(),
            player,
            prepared,
            true,
            Some(vec![0.5; 4_800]),
            None,
            None,
            switchable,
            None,
        );
        assert!(output.by_ref().take(4_800).all(|sample| sample > 0.0));
        assert_eq!(playback.tab_preview_position(), None);
        assert!(output.by_ref().take(4_800).all(|sample| sample > 0.0));
        assert!(output.by_ref().take(2_400).all(|sample| sample < 0.0));
        let first = playback.tab_preview_position().unwrap();
        assert!(output.by_ref().take(4_800).all(|sample| sample < 0.0));
        let second = playback.tab_preview_position().unwrap();
        assert!((0.015..0.03).contains(&first));
        assert!((first - second).abs() < 0.006);
    }

    fn tone() -> Track {
        let rate = 16_000u32;
        let pcm: Vec<_> = (0..rate * 2)
            .flat_map(|frame| {
                let phase = std::f64::consts::TAU * 440.0 * f64::from(frame) / f64::from(rate);
                ((phase.sin() * 12_000.0) as i16).to_le_bytes()
            })
            .collect();
        let mut wav = Vec::new();
        wav.extend(b"RIFF");
        wav.extend((36 + pcm.len() as u32).to_le_bytes());
        wav.extend(b"WAVEfmt ");
        wav.extend(16u32.to_le_bytes());
        wav.extend(1u16.to_le_bytes());
        wav.extend(1u16.to_le_bytes());
        wav.extend(rate.to_le_bytes());
        wav.extend((rate * 2).to_le_bytes());
        wav.extend(2u16.to_le_bytes());
        wav.extend(16u16.to_le_bytes());
        wav.extend(b"data");
        wav.extend((pcm.len() as u32).to_le_bytes());
        wav.extend(pcm);
        Track::decode(wav.into()).unwrap()
    }

    fn guide_slot(track: PreparedTrack) -> SharedGuideSlot {
        let slot = Arc::new(OnceLock::new());
        let _ = slot.set(Arc::new(track));
        slot
    }

    #[test]
    fn backing_guide_produces_guitar_after_score_rest_and_alignment_offset() {
        let score: stringnote_score::Score = stringnote_score::decode_json(br#"{"TabSections":[{"ColumnsPerBar":8,"Bars":[{"Notes":[{"Column":1,"StringIndex":1,"Fret":"8"}],"ColumnMetas":[{"Column":0,"Duration":"Eighth","IsRest":true}]}]}]}"#).unwrap();
        let steps = score.tab_editor_preview(0, None).unwrap();
        let mut source = tone().prepare(1.0, None).unwrap();
        let level = Arc::new(AtomicU32::new(0.7f32.to_bits()));
        let guide = soundfont::render_tab_preview(steps, 120.0, GuitarTone::Electric).unwrap();
        let rate = source.sample_rate().get() as usize;
        source.set_mix(practice_mix::BackingMix {
            backing_gain: Arc::new(AtomicU32::new(0.0f32.to_bits())),
            sync_offset: 0.3,
            bpm: 120,
            click: None,
            guide: Some((guide_slot(guide), Arc::clone(&level))),
        });
        let mix = source.by_ref();
        let actual: Vec<f32> = mix.by_ref().take(rate * 7 / 10).collect();
        level.store(0.0f32.to_bits(), Ordering::Relaxed);
        assert!(mix.by_ref().take(rate / 20).all(|s| s.abs() < 0.0001));
        level.store(0.7f32.to_bits(), Ordering::Relaxed);
        assert!(mix.take(rate / 10).any(|s| s.abs() > 0.002));
        assert!(actual[..rate / 2].iter().all(|sample| sample.abs() < 0.0001));
        assert!(actual[rate * 6 / 10..].iter().any(|sample| sample.abs() > 0.002),
            "the linked synth should be present even when the backing file is muted");
    }

    #[test]
    fn backing_guide_and_click_repeat_and_seek_at_the_same_phase() {
        let score: stringnote_score::Score = stringnote_score::decode_json(br#"{"TabSections":[{"ColumnsPerBar":8,"Bars":[{"Notes":[{"Column":0,"StringIndex":1,"Fret":"8"}]}]}]}"#).unwrap();
        let steps = score.tab_editor_preview(0, None).unwrap();
        let track = tone();
        for speed in [1.0, 0.5, 0.75, 1.25] {
            let gain = Arc::new(AtomicU32::new(0.7f32.to_bits()));
            let make = |backing_gain: f32, click: bool, guitar: bool| {
                let mut stream = track.prepare(speed, Some((0.25, 1.25))).unwrap();
                let rate = stream.sample_rate().get();
                stream.set_mix(practice_mix::BackingMix {
                    backing_gain: Arc::new(AtomicU32::new(backing_gain.to_bits())),
                    sync_offset: 0.5,
                    bpm: 120,
                    click: click.then(|| (practice_mix::ClickTrack::new(rate, 4, 1.0), Arc::clone(&gain))),
                    guide: guitar.then(|| (
                        guide_slot(render_backing_guide(steps.clone(), 120, 0.5, speed, stream.clock(), GuitarTone::Electric).unwrap().unwrap()),
                        Arc::new(AtomicU32::new(0.7f32.to_bits())),
                    )),
                });
                stream
            };
            let stream = make(0.2, true, true);
            let frames = (stream.clock().output_duration * f64::from(stream.sample_rate().get())).round() as usize;
            let mixed: Vec<_> = stream.take(2 * frames).collect();
            assert_eq!(mixed.len(), 2 * frames);
            assert_eq!(&mixed[..frames], &mixed[frames..], "all lanes reset together at {speed}×");
            let only_guitar = make(0.0, false, true).take(frames).collect::<Vec<_>>();
            let only_click = make(0.0, true, false).take(frames).collect::<Vec<_>>();
            let only_backing = make(0.2, false, false).take(frames).collect::<Vec<_>>();
            let lead = frames / 4;
            assert!(only_guitar[..lead.saturating_sub(2)].iter().all(|sample| sample.abs() < 0.0001));
            assert!(only_click[..lead.saturating_sub(2)].iter().all(|sample| sample.abs() < 0.0001));
            assert!(only_guitar[lead..lead + 500].iter().any(|sample| sample.abs() > 0.002));
            assert!(only_click[lead..lead + 500].iter().any(|sample| sample.abs() > 0.002));
            for at in 0..frames {
                let sum = (only_backing[at] + only_click[at] + only_guitar[at]).clamp(-1.0, 1.0);
                assert!((mixed[at] - sum).abs() < 0.0001);
            }
            // Muting the metronome changes only its contribution, without seeking
            // or restarting the clock used by guitar and backing.
            let mut muted = make(0.0, true, true);
            muted.try_seek(Duration::from_secs_f64(muted.clock().output_duration * 0.25)).unwrap();
            gain.store(0.0f32.to_bits(), Ordering::Relaxed);
            let after_seek: Vec<_> = muted.take(450).collect();
            assert_eq!(after_seek, only_guitar[lead..lead + 450]);
        }
    }

    #[test]
    fn backing_window_matches_full_guide_with_signed_offsets_and_two_wraps() {
        let score: stringnote_score::Score = stringnote_score::decode_json(br#"{"TabSections":[{"ColumnsPerBar":8,"Bars":[{"Notes":[{"Column":0,"StringIndex":1,"Fret":"8"}],"ColumnMetas":[{"Column":0,"Duration":"Half","LetRing":true}]}]}]}"#).unwrap();
        let steps = score.tab_editor_preview(0, None).unwrap();
        for speed in [0.5, 0.75] {
            for offset in [-0.37, 0.15] {
                let make = |window: bool| {
                    let mut stream = tone().prepare(speed, Some((0.42, 0.77))).unwrap();
                    let guide = if window {
                        render_backing_guide(steps.clone(), 120, offset, speed, stream.clock(), GuitarTone::Electric).unwrap().unwrap()
                    } else {
                        soundfont::render_tab_preview(steps.clone(), 120.0 * f64::from(speed), GuitarTone::Electric).unwrap()
                    };
                    stream.set_mix(practice_mix::BackingMix {
                        backing_gain: Arc::new(AtomicU32::new(0.0f32.to_bits())),
                        sync_offset: offset,
                        bpm: 120,
                        click: None,
                        guide: Some((guide_slot(guide), Arc::new(AtomicU32::new(0.7f32.to_bits())))),
                    });
                    stream
                };
                let stream = make(true);
                let frames = (stream.clock().output_duration * f64::from(stream.sample_rate().get())).round() as usize;
                let actual: Vec<_> = stream.take(frames * 3).collect();
                let expected: Vec<_> = make(false).take(frames).collect();
                assert!(expected[..200].iter().any(|sample| sample.abs() > 0.001));
                for pass in actual.chunks_exact(frames) {
                    for (value, reference) in pass.iter().zip(&expected) {
                        assert!((value - reference).abs() < 0.000_01, "{speed}× offset {offset}");
                    }
                }
                let mut seek = make(true);
                let frame = frames / 3;
                seek.try_seek(Duration::from_secs_f64(frame as f64 / f64::from(seek.sample_rate().get()))).unwrap();
                for (value, reference) in seek.take(200).zip(&expected[frame..frame + 200]) {
                    assert!((value - reference).abs() < 0.000_01, "seek at {speed}× offset {offset}");
                }
            }
        }
    }

    #[test]
    fn slows_wav_to_three_quarter_tempo_without_lowering_pitch() {
        let track = tone();
        assert_eq!(track.duration(), 2.0);
        let mut playback = track.prepare(0.75, Some((0.25, 1.75))).unwrap();
        let rate = playback.sample_rate().get() as usize;
        let samples: Vec<_> = playback.by_ref().take(rate * 2).collect();
        assert_eq!(samples.len(), rate * 2);
        let crossings = samples[rate / 2..rate * 3 / 2]
            .windows(2)
            .filter(|pair| pair[0] <= 0.0 && pair[1] > 0.0)
            .count();
        assert!((435..=445).contains(&crossings), "{crossings} Hz");
    }

    #[test]
    fn repeats_exact_pcm_boundary_and_maps_position_to_original_range() {
        let mut stream = tone().prepare(1.0, Some((0.25, 0.75))).unwrap();
        let clock = stream.clock();
        let first = stream.by_ref().take(4).collect::<Vec<_>>();
        let repeated = stream.skip(8000 - first.len()).take(4).collect::<Vec<_>>();
        assert_eq!(first, repeated);
        assert_eq!(clock.source_position(0.25), 0.5);
        assert_eq!(clock.source_position(0.5), 0.25);
        assert_eq!(clock.source_position(30.25), 0.5);
    }

    #[test]
    fn seeking_inside_loop_keeps_the_original_repeat_boundary() {
        let track = tone();
        let mut stream = track.prepare(1.0, Some((0.25, 0.75))).unwrap();
        let expected = track
            .prepare(1.0, Some((0.25, 0.75)))
            .unwrap()
            .skip(4000)
            .take(8004)
            .collect::<Vec<_>>();
        stream.try_seek(Duration::from_secs_f64(0.25)).unwrap();
        assert_eq!(stream.take(8004).collect::<Vec<_>>(), expected);
    }

    #[test]
    fn seeking_maps_original_seconds_to_stretched_audio() {
        let clock = PlaybackClock {
            start: 0.0,
            end: 12.0,
            output_duration: 24.0,
            looping: false,
        };
        let output = clock.output_position(4.5).unwrap();
        assert_eq!(output.as_secs_f64(), 9.0);
        assert_eq!(clock.source_position(output.as_secs_f64()), 4.5);
        for target in [-0.1, 12.0, f64::NAN] {
            assert!(clock.output_position(target).is_none());
        }
    }

    #[test]
    fn rejects_invalid_loop_ranges_and_speed() {
        let track = tone();
        assert!(track.prepare(0.0, None).is_err());
        assert!(track.prepare(1.0, Some((0.5, 0.52))).is_err());
        assert!(track.prepare(1.0, Some((0.5, 2.1))).is_err());
    }

    #[test]
    fn count_in_gain_is_independent_of_guitar_gain_on_tab_preview() {
        let score: stringnote_score::Score = stringnote_score::decode_json(
            br#"{"TabSections":[{"ColumnsPerBar":8,"Bars":[{"Notes":[{"Column":0,"StringIndex":0,"Fret":"5"}]}]}]}"#,
        )
        .unwrap();
        let steps = score.tab_preview(0).unwrap();
        let prepared = Playback::prepare_tab(steps, 120.0, GuitarTone::Steel).unwrap();
        let rate = prepared.sample_rate.get() as usize;
        let channels = usize::from(prepared.channels.get());
        let (output, rx) = AudioOutput::in_memory();
        let count_in_gain = Arc::new(AtomicU32::new(0.0f32.to_bits()));
        let guitar_gain = Arc::new(AtomicU32::new(0.8f32.to_bits()));
        let _playback = Playback::start_prepared_tab_with_gains(
            &output,
            prepared,
            120.0,
            false,
            Some((2, 4)),
            Some(count_in_gain),
            Some(guitar_gain),
            false,
        )
        .unwrap();
        let mut samples = rx.recv().unwrap();
        let count_in_frames = rate; // 2 beats at 120 BPM = 1.0s
        let count_in_chunk: Vec<f32> = samples.by_ref().take(count_in_frames * channels).collect();
        let guitar_chunk: Vec<f32> = samples.take((rate / 4) * channels).collect();
        assert!(
            count_in_chunk.iter().all(|s| s.abs() < 1e-5),
            "count-in should be muted when count_in_gain is 0.0"
        );
        assert!(
            guitar_chunk.iter().any(|s| s.abs() > 0.005),
            "guitar should still play when guitar_gain is 0.8"
        );
    }

    #[test]
    fn non_looping_half_speed_backing_guide_clips_to_backing_window() {
        // 320s TAB (>5 min, so 640s at 0.5x > 10 min if unwindowed), paired with a 2.0s backing track.
        let score: stringnote_score::Score = stringnote_score::decode_json(
            br#"{"TabSections":[{"ColumnsPerBar":8,"Bars":[{"Notes":[{"Column":0,"StringIndex":0,"Fret":"5"}],"ColumnMetas":[{"Column":0,"Duration":"Whole"}]}]}]}"#,
        )
        .unwrap();
        let base_step = score.tab_preview(0).unwrap().into_iter().next().unwrap();
        let steps: Vec<_> = (0..160)
            .map(|bar| {
                let mut step = base_step.clone();
                step.bar = bar;
                step.visit = bar;
                step.quarter_beats = 4.0;
                step
            })
            .collect();
        let clock = PlaybackClock {
            start: 0.0,
            end: 2.0,
            output_duration: 4.0,
            looping: false,
        };
        let rendered = render_backing_guide(steps, 120, 0.0, 0.5, clock, GuitarTone::Steel)
            .expect("non-looping 0.5x guide clipped to backing span must not exceed cap")
            .unwrap();
        assert!(rendered.end_seconds <= 4.5);
        assert!(rendered.covers_window(0.0, 4.0));
        assert!(!rendered.covers_window(0.0, 6.0));
    }

    #[test]
    fn start_backing_at_matches_seek_and_resets_offset_after_seek() {
        let track = tone();
        let (output, rx) = AudioOutput::in_memory();
        let (playback, started) = Playback::start_backing_at(
            &output,
            &track,
            1.0,
            Some((0.25, 1.25)),
            Some(0.75),
            0.8,
            None,
            false,
        )
        .unwrap();
        assert!((started - 0.75).abs() < 1e-6);
        assert!((playback.position() - 0.75).abs() < 0.01);
        let mut samples = rx.recv().unwrap();
        // Advance 0.25s (4000 frames @ 16 kHz) -> should reach ~1.0s
        let chunk: Vec<f32> = samples.by_ref().take(4_000).collect();
        assert_eq!(chunk.len(), 4_000);
        let pos = playback.position();
        assert!((pos - 1.0).abs() < 0.02, "expected ~1.0s after 0.25s, got {pos}");
        // Seeking afterwards resets the initial offset cleanly without double-counting.
        // Rodio's Player::try_seek blocks until the output consumer polls the queue, so
        // pump the in-memory output concurrently while seeking.
        let seek_result = std::thread::scope(|scope| {
            let drainer = scope.spawn(|| {
                let _ = samples.by_ref().take(256).count();
            });
            let result = playback.seek(0.4);
            drainer.join().unwrap();
            result
        });
        seek_result.unwrap();
        let after_seek = playback.position();
        assert!(
            (after_seek - 0.4).abs() < 0.04,
            "expected ~0.4s right after seek, got {after_seek}"
        );
    }

    #[test]
    fn lazy_guide_slot_activates_mid_stream_without_restart() {
        let score: stringnote_score::Score = stringnote_score::decode_json(
            br#"{"TabSections":[{"ColumnsPerBar":8,"Bars":[{"Notes":[{"Column":0,"StringIndex":1,"Fret":"8"}],"ColumnMetas":[{"Column":0,"Duration":"Whole","LetRing":true}]}]}]}"#,
        )
        .unwrap();
        let steps = score.tab_editor_preview(0, None).unwrap();
        let mut stream = tone().prepare(1.0, None).unwrap();
        let rate = stream.sample_rate().get() as usize;
        let slot: SharedGuideSlot = Arc::new(OnceLock::new());
        let level = Arc::new(AtomicU32::new(0.0f32.to_bits()));
        stream.set_mix(practice_mix::BackingMix {
            backing_gain: Arc::new(AtomicU32::new(0.0f32.to_bits())),
            sync_offset: 0.0,
            bpm: 120,
            click: None,
            guide: Some((Arc::clone(&slot), Arc::clone(&level))),
        });
        // Muted + empty slot produces silence without panicking.
        assert!(stream.by_ref().take(rate / 10).all(|s| s.abs() < 1e-6));
        // Unmuting and populating the OnceLock activates guide audio seamlessly.
        let guide = render_backing_guide_window(steps, 120, 0.0, 1.0, (0.0, 2.0), GuitarTone::Electric)
            .unwrap()
            .unwrap();
        assert!(guide.covers_window(0.0, 100.0), "unclipped short tab covers any later window");
        let _ = slot.set(guide);
        level.store(0.8f32.to_bits(), Ordering::Relaxed);
        assert!(stream.take(rate / 5).any(|s| s.abs() > 0.002));
    }

    #[test]
    fn tab_preview_starts_at_offset_and_shares_pcm_without_copy() {
        let (output, outputs) = AudioOutput::in_memory();
        let rate = 1_000u32;
        let samples: Vec<f32> = (0..2_000)
            .map(|frame| if frame < 1_000 { 0.25 } else { -0.75 })
            .collect();
        let base = PreparedTrack {
            tab_mix: None,
            channels: NonZeroU16::new(1).unwrap(),
            sample_rate: NonZeroU32::new(rate).unwrap(),
            samples: Arc::from(samples),
            start_seconds: 0.0,
            end_seconds: 2.0,
            clipped_end: false,
        };
        let shared = base.share_audio_only();
        assert!(Arc::ptr_eq(&base.samples, &shared.samples));
        let playback = Playback::create_prepared_tab_at(
            &output,
            shared,
            120.0,
            false,
            None,
            None,
            None,
            false,
            Some(1.0),
            true,
        )
        .unwrap();
        assert!(playback.is_paused());
        let cursor = playback.tab_preview_position().unwrap();
        assert!((cursor - 1.0).abs() < 0.005, "expected paused cursor at 1.0s, got {cursor}");
        playback.set_paused(false);
        let mut out = outputs.recv().unwrap();
        let first_samples: Vec<f32> = out.by_ref().take(64).collect();
        assert!(first_samples.iter().all(|&s| s < -0.4), "expected audio from 1.0s onward");
    }

    #[test]
    fn paused_backing_seek_stays_paused_and_count_in_first_note_aligns() {
        let rate = 16_000u32;
        let frames = rate * 2;
        let pcm: Vec<u8> = (0..frames)
            .flat_map(|frame| {
                let sample: i16 = if frame < rate { 8_000 } else { -14_000 };
                sample.to_le_bytes()
            })
            .collect();
        let mut wav = Vec::new();
        wav.extend(b"RIFF");
        wav.extend((36 + pcm.len() as u32).to_le_bytes());
        wav.extend(b"WAVEfmt ");
        wav.extend(16u32.to_le_bytes());
        wav.extend(1u16.to_le_bytes());
        wav.extend(1u16.to_le_bytes());
        wav.extend(rate.to_le_bytes());
        wav.extend((rate * 2).to_le_bytes());
        wav.extend(2u16.to_le_bytes());
        wav.extend(16u16.to_le_bytes());
        wav.extend(b"data");
        wav.extend((pcm.len() as u32).to_le_bytes());
        wav.extend(pcm);
        let track = Track::decode(wav.into()).unwrap();

        let (output, rx) = AudioOutput::in_memory();
        let (playback, _) = Playback::start_backing_at(
            &output,
            &track,
            1.0,
            None,
            Some(0.1),
            1.0,
            None,
            true,
        )
        .unwrap();
        assert!(playback.is_paused());
        let mut samples = rx.recv().unwrap();

        // Seek while paused: pump the paused consumer concurrently so Rodio processes the seek
        // command while emitting silence and staying paused.
        let (seek_res, paused_silence) = std::thread::scope(|scope| {
            let drainer = scope.spawn(|| samples.by_ref().take(512).collect::<Vec<f32>>());
            let res = playback.seek(1.25);
            (res, drainer.join().unwrap())
        });
        seek_res.unwrap();
        assert!(playback.is_paused(), "seeking while paused must remain paused");
        assert!(
            paused_silence.iter().all(|&s| s.abs() < 1e-6),
            "paused playback must not leak audio during seek"
        );
        let pos = playback.position();
        assert!(
            (pos - 1.25).abs() < 0.04,
            "expected paused seek position near 1.25s, got {pos}"
        );

        // Resume and verify audio continues from the seek target (>= 1.0s negative waveform).
        playback.set_paused(false);
        let resumed: Vec<f32> = samples.by_ref().take(256).collect();
        assert!(
            resumed.iter().any(|&s| s < -0.25),
            "resumed playback after paused seek must render target region samples"
        );
        drop(playback);
        drop(samples);

        // Count-in first-note alignment: 4 beats at 120 BPM = 2.0s count-in precedes first note.
        let score: stringnote_score::Score = stringnote_score::decode_json(
            br#"{"TabSections":[{"ColumnsPerBar":4,"Bars":[{"Notes":[{"Column":0,"StringIndex":0,"Fret":"5"}],"ColumnMetas":[{"Column":0,"Duration":"Whole"}]}]}]}"#,
        )
        .unwrap();
        let steps = score.tab_preview(0).unwrap();
        let prepared = Playback::prepare_tab(steps, 120.0, GuitarTone::Steel).unwrap();
        let tab_rate = prepared.sample_rate.get() as usize;
        let channels = usize::from(prepared.channels.get());
        let (tab_out, tab_rx) = AudioOutput::in_memory();
        let tab_play = Playback::start_prepared_tab_with_gains(
            &tab_out,
            prepared,
            120.0,
            false,
            Some((4, 4)),
            Some(Arc::new(AtomicU32::new(0.8_f32.to_bits()))),
            Some(Arc::new(AtomicU32::new(0.8_f32.to_bits()))),
            false,
        )
        .unwrap();
        let mut tab_samples = tab_rx.recv().unwrap();
        let half_count_in = tab_rate * channels;
        let count_in_first_half: Vec<f32> = tab_samples.by_ref().take(half_count_in).collect();
        assert!(count_in_first_half.iter().any(|&s| s.abs() > 0.01), "count-in click should be audible");
        assert!(tab_play.tab_preview_position().is_none(), "cursor stays in count-in before beat 4 completes");
        let _rest_count_in: Vec<f32> = tab_samples.by_ref().take(half_count_in).collect();
        let first_note_attack: Vec<f32> = tab_samples.by_ref().take((tab_rate / 4) * channels).collect();
        assert!(
            first_note_attack.iter().any(|&s| s.abs() > 0.005),
            "first note must sound immediately after count-in ends"
        );
        assert!(tab_play.tab_preview_position().is_some());
    }

    #[test]
    fn repeated_open_play_stop_drop_releases_all_backing_stream_threads_and_device() {
        let track = tone();
        let (output, rx) = AudioOutput::in_memory();
        let speeds = [0.75_f32, 1.0, 1.25];
        for i in 0..9 {
            let speed = speeds[i % speeds.len()];
            let (playback, _) = Playback::start_backing_at(
                &output,
                &track,
                speed,
                Some((0.2, 1.2)),
                Some(0.3),
                0.8,
                None,
                false,
            )
            .unwrap();
            let mut stream = rx.recv().unwrap();
            let pulled: Vec<f32> = stream.by_ref().take(256).collect();
            assert_eq!(pulled.len(), 256);
            drop(playback);
            drop(stream);
        }
        let deadline = std::time::Instant::now() + Duration::from_secs(3);
        while output.active_backing_streams() > 0 {
            assert!(
                std::time::Instant::now() < deadline,
                "backing decode threads leaked: {}",
                output.active_backing_streams()
            );
            std::thread::sleep(Duration::from_millis(10));
        }
        output.release_device();
        assert!(!output.has_open_device());
    }

    #[test]
    fn p16_count_in_and_first_note_align_without_duplication_or_loop_drift() {
        let rate = 48_000_usize;
        let channels = 2_usize;
        let beat_frames = rate / 2; // 120 BPM => 0.5s = 24,000 frames per quarter beat
        let count_in_frames = beat_frames * 4; // 4/4 count-in = 96,000 frames
        let track_frames = beat_frames; // 1-beat synthetic loop track

        let mut raw = vec![0.11_f32; track_frames * channels];
        // Distinct marker on frame 0 so any 1-frame drift or duplication is immediately caught.
        raw[0] = 0.77;
        raw[1] = 0.77;
        let prepared = PreparedTrack {
            channels: NonZeroU16::new(channels as u16).unwrap(),
            sample_rate: NonZeroU32::new(rate as u32).unwrap(),
            samples: Arc::from(raw),
            start_seconds: 0.0,
            end_seconds: track_frames as f64 / rate as f64,
            clipped_end: false,
            tab_mix: None,
        };
        let (output, rx) = AudioOutput::in_memory();
        let _playback = Playback::start_prepared_tab_with_gains(
            &output,
            prepared,
            120.0,
            true,
            Some((4, 4)),
            Some(Arc::new(AtomicU32::new(1.0_f32.to_bits()))),
            Some(Arc::new(AtomicU32::new(1.0_f32.to_bits()))),
            false,
        )
        .unwrap();

        let mut stream = rx.recv().unwrap();
        let count_in_pcm: Vec<f32> = stream.by_ref().take(count_in_frames * channels).collect();
        assert_eq!(count_in_pcm.len(), count_in_frames * channels);
        // All 4 count-in beats must strike at exact beat boundaries, and beat 1 must be louder (accent).
        let beat_peak = |beat_idx: usize| -> f32 {
            let start = beat_idx * beat_frames * channels;
            let end = start + 256 * channels;
            count_in_pcm[start..end]
                .iter()
                .map(|s| s.abs())
                .fold(0.0_f32, f32::max)
        };
        assert!(beat_peak(0) > beat_peak(1), "beat 1 of count-in must be accented");
        for b in 0..4 {
            assert!(beat_peak(b) > 0.05, "count-in beat {b} missing");
        }
        // Frame 0 of cycle 1 must begin immediately at sample count_in_frames * channels (0-frame drift).
        let cycle1: Vec<f32> = stream.by_ref().take(track_frames * channels).collect();
        assert!(
            (cycle1[0] - 0.77).abs() < 1e-5 && (cycle1[1] - 0.77).abs() < 1e-5,
            "first note must start at exact frame after beat 4 without drift or duplicate click: got ({}, {})",
            cycle1[0],
            cycle1[1]
        );
        assert!(
            (cycle1[2] - 0.11).abs() < 1e-5,
            "second frame must be body sample, not duplicated attack: got {}",
            cycle1[2]
        );
        // Loop cycle 2 must start immediately on frame 0 of the track (count-in runs strictly once!).
        let cycle2_head: Vec<f32> = stream.by_ref().take(4).collect();
        assert!(
            (cycle2_head[0] - 0.77).abs() < 1e-5 && (cycle2_head[2] - 0.11).abs() < 1e-5,
            "second loop cycle must skip count-in and align at 0-frame drift: got {:?}",
            cycle2_head
        );
    }
}
