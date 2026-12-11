use rodio::{DeviceSinkBuilder, MixerDeviceSink, Player, Source, buffer::SamplesBuffer};
use std::{
    num::{NonZeroU16, NonZeroU32},
    sync::{
        Arc, Mutex,
        atomic::{AtomicU32, Ordering},
    },
    time::Duration,
};

mod backing_stream;
mod practice_mix;
mod soundfont;
mod tab_expression;
pub use backing_stream::Track;
pub use soundfont::GuitarTone;

pub struct PreparedTrack {
    channels: NonZeroU16,
    sample_rate: NonZeroU32,
    samples: Vec<f32>,
    start_seconds: f64,
    end_seconds: f64,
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
    clock: PlaybackClock,
}

#[derive(Default)]
pub struct AudioOutput(Mutex<Option<MixerDeviceSink>>);

pub struct Metronome(Player);

impl Metronome {
    pub fn set_volume(&self, volume: f32) -> Result<(), String> {
        validate_volume(volume)?;
        self.0.set_volume(volume);
        Ok(())
    }
}

impl AudioOutput {
    fn player(&self) -> Result<Player, String> {
        let mut output = self.0.lock().map_err(|error| error.to_string())?;
        if output.is_none() {
            *output =
                Some(DeviceSinkBuilder::open_default_sink().map_err(|error| error.to_string())?);
        }
        Ok(Player::connect_new(output.as_ref().unwrap().mixer()))
    }

    pub fn metronome(&self, bpm: i32, beats: u8, volume: f32) -> Result<Metronome, String> {
        if !(30..=240).contains(&bpm) || !matches!(beats, 2 | 3 | 4 | 6) {
            return Err("节拍器须使用 30–240 BPM 及 2、3、4 或 6 拍。".into());
        }
        validate_volume(volume)?;
        let rate = 32_000;
        let period = f64::from(rate) * 60.0 / f64::from(bpm);
        let frames = (period * f64::from(beats)).round() as u64;
        let click = practice_mix::ClickTrack::new(rate, beats, 1.0);
        let samples: Vec<_> = (0..frames)
            .map(|frame| click.sample(frame, 0.0, period))
            .collect();
        let player = self.player()?;
        player.set_volume(volume);
        player.append(
            SamplesBuffer::new(
                NonZeroU16::new(1).unwrap(),
                NonZeroU32::new(rate).unwrap(),
                samples,
            )
            .repeat_infinite(),
        );
        Ok(Metronome(player))
    }
}

pub struct BackingSync {
    pub bpm: i32,
    pub offset: f64,
    pub click: Option<(u8, f32)>,
    pub guide: Option<(Vec<stringnote_score::TabPlaybackStep>, GuitarTone, f32)>,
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
        validate_volume(volume)?;
        let mut source = track.prepare(speed, range)?;
        let clock = source.clock();
        let backing_gain = Arc::new(AtomicU32::new(volume.to_bits()));
        let mut mix = practice_mix::BackingMix {
            backing_gain: Arc::clone(&backing_gain),
            sync_offset: 0.0,
            bpm: 80,
            click: None,
            guide: None,
        };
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
                mix.click = Some(practice_mix::ClickTrack::new(
                    source.sample_rate().get(),
                    beats,
                    gain,
                ));
            }
            if let Some((steps, tone, gain)) = sync.guide {
                validate_volume(gain)?;
                let effective_bpm = f64::from(sync.bpm) * f64::from(speed);
                mix.guide = Some((
                    soundfont::render_tab_preview(steps, effective_bpm, tone)?,
                    gain,
                ));
            }
        }
        source.set_mix(mix);
        let player = output.player()?;
        if paused {
            player.pause();
        }
        player.append(source);
        Ok(Self {
            player,
            backing_gain: Some(backing_gain),
            clock,
        })
    }

    pub fn preview_tab(
        output: &AudioOutput,
        steps: impl IntoIterator<Item = stringnote_score::TabPlaybackStep>,
        bpm: i32,
        tone: GuitarTone,
    ) -> Result<Self, String> {
        if !(24..=240).contains(&bpm) {
            return Err("节拍须在 24–240 BPM。".into());
        }
        let prepared = soundfont::render_tab_preview(steps, f64::from(bpm), tone)?;
        Self::start(output, prepared, 0.75)
    }

    fn start(output: &AudioOutput, prepared: PreparedTrack, volume: f32) -> Result<Self, String> {
        validate_volume(volume)?;
        let player = output.player()?;
        player.set_volume(volume);
        let source = SamplesBuffer::new(prepared.channels, prepared.sample_rate, prepared.samples);
        let clock = PlaybackClock {
            start: prepared.start_seconds,
            end: prepared.end_seconds,
            output_duration: source
                .total_duration()
                .expect("PCM has a finite duration")
                .as_secs_f64(),
            looping: false,
        };
        player.append(source);
        Ok(Self {
            player,
            backing_gain: None,
            clock,
        })
    }

    pub fn position(&self) -> f64 {
        if !self.clock.looping && self.finished() {
            self.clock.end
        } else {
            self.clock
                .source_position(self.player.get_pos().as_secs_f64())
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

    pub fn seek(&self, seconds: f64) -> Result<(), String> {
        if self.finished() {
            return Err("伴奏已结束，请重新播放。".into());
        }
        let position = self
            .clock
            .output_position(seconds)
            .ok_or("跳转位置超出当前播放范围。")?;
        self.player
            .try_seek(position)
            .map_err(|error| error.to_string())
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
}
