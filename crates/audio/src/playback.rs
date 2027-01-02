use crate::{
    AudioOutput, BackingGuideInput, BackingSync, GuitarTone, Playback, PlaybackClock,
    PreparedTrack, TabClick, Track, atomic_gain, practice_mix, render_backing_guide, soundfont,
    tab_loop, validate_volume,
};
use rodio::{Player, Source, buffer::SamplesBuffer};
use std::sync::{
    Arc, OnceLock,
    atomic::{AtomicU32, AtomicU64, Ordering},
};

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

    pub fn prepare_tab_for_key(
        steps: impl IntoIterator<Item = stringnote_score::TabPlaybackStep>,
        bpm: f64,
        tone_key: &str,
    ) -> Result<PreparedTrack, String> {
        if !(24.0..=240.0).contains(&bpm) {
            return Err("节拍须在 24–240 BPM。".into());
        }
        soundfont::render_tab_preview_for_key(steps, bpm, tone_key)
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

    pub fn prepare_tab_with_click_for_key(
        steps: &[stringnote_score::TabPlaybackStep],
        bpm: f64,
        tone_key: &str,
        click: Option<&TabClick>,
    ) -> Result<PreparedTrack, String> {
        let mut prepared = Self::prepare_tab_for_key(steps.iter().cloned(), bpm, tone_key)?;
        if let Some(click) = click {
            Self::attach_tab_click(&mut prepared, steps, bpm, click)?;
        }
        Ok(prepared)
    }

    #[allow(clippy::too_many_arguments)]
    pub(crate) fn start(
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
