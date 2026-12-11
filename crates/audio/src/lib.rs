use rodio::source::SeekError;
use rodio::{Decoder, DeviceSinkBuilder, MixerDeviceSink, Player, Source, buffer::SamplesBuffer};
use std::{
    io::Cursor,
    num::{NonZeroU16, NonZeroU32},
    sync::Arc,
    time::Duration,
};
use wsola::{Error, TimeStretch};

mod soundfont;
pub use soundfont::GuitarTone;

const MAX_SAMPLES: usize = 48_000_000;

pub struct Track {
    channels: NonZeroU16,
    sample_rate: NonZeroU32,
    samples: Vec<f32>,
}

pub struct PreparedTrack {
    channels: NonZeroU16,
    sample_rate: NonZeroU32,
    samples: Vec<f32>,
    start_seconds: f64,
    end_seconds: f64,
    looping: bool,
}

impl Track {
    pub fn decode(bytes: Arc<[u8]>) -> Result<Self, String> {
        let decoder = Decoder::try_from(Cursor::new(bytes)).map_err(|error| error.to_string())?;
        let channels = decoder.channels();
        let sample_rate = decoder.sample_rate();
        if channels.get() > 2 || !(8_000..=192_000).contains(&sample_rate.get()) {
            return Err("伴奏须为单声道或立体声，采样率须在 8–192 kHz。".into());
        }
        let samples: Vec<_> = decoder.take(MAX_SAMPLES + 1).collect();
        if samples.is_empty() || samples.len() > MAX_SAMPLES {
            return Err("伴奏为空或超出原型的解码容量。".into());
        }
        if !samples.len().is_multiple_of(usize::from(channels.get())) {
            return Err("伴奏包含不完整的采样帧。".into());
        }
        Ok(Self {
            channels,
            sample_rate,
            samples,
        })
    }

    pub fn duration(&self) -> f64 {
        (self.samples.len() / usize::from(self.channels.get())) as f64
            / f64::from(self.sample_rate.get())
    }

    pub fn prepare(&self, speed: f32, range: Option<(f64, f64)>) -> Result<PreparedTrack, String> {
        if !(0.5..=1.5).contains(&speed) {
            return Err("播放速度须在 0.5× 至 1.5× 之间。".into());
        }
        let (start, end) = range.unwrap_or((0.0, self.duration()));
        if !start.is_finite()
            || !end.is_finite()
            || start < 0.0
            || end > self.duration()
            || (range.is_some() && end - start < 0.1)
        {
            return Err("循环范围须在伴奏时长内，且至少相隔 0.1 秒。".into());
        }
        let rate = f64::from(self.sample_rate.get());
        let channels = usize::from(self.channels.get());
        let start_frame = (start * rate).round() as usize;
        let end_frame = (end * rate).round() as usize;
        let source = &self.samples[start_frame * channels..end_frame * channels];
        let samples = if speed == 1.0 {
            source.to_vec()
        } else {
            stretch(source, self.sample_rate, self.channels, speed)?
        };
        Ok(PreparedTrack {
            channels: self.channels,
            sample_rate: self.sample_rate,
            samples,
            start_seconds: start,
            end_seconds: end,
            looping: range.is_some(),
        })
    }
}

fn stretch(
    source: &[f32],
    rate: NonZeroU32,
    channels: NonZeroU16,
    speed: f32,
) -> Result<Vec<f32>, String> {
    let channels_count = usize::from(channels.get());
    let frames = (source.len() as f64 / channels_count as f64 / f64::from(speed)).round() as usize;
    let target_samples = frames * channels_count;
    if target_samples > MAX_SAMPLES {
        return Err("变速后的伴奏超出原型的解码容量。".into());
    }
    let mut effect = TimeStretch::new(rate, channels).map_err(|error| error.to_string())?;
    effect.set_tempo(speed);
    let mut block = vec![0.0; effect.min_output_buff_size() * 4];
    let mut samples = Vec::with_capacity(target_samples);
    let mut pull = |effect: &mut TimeStretch| -> Result<(), String> {
        loop {
            match effect.pull(&mut block) {
                Ok(0) | Err(Error::NotEnoughInput) => return Ok(()),
                Ok(written) => {
                    let remaining = target_samples - samples.len();
                    samples.extend_from_slice(&block[..written.min(remaining)]);
                    if samples.len() == target_samples {
                        return Ok(());
                    }
                }
                Err(error) => return Err(error.to_string()),
            }
        }
    };
    for chunk in source.chunks(4096 * channels_count) {
        effect.push(chunk);
        pull(&mut effect)?;
    }
    effect.set_draining();
    pull(&mut effect)?;
    if samples.is_empty() {
        return Err("无法为这段伴奏生成变速音频。".into());
    }
    Ok(samples)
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

// Rodio's generic repeat buffers its source and cannot seek. SamplesBuffer
// already owns shared PCM, so restarting from a clone only resets its cursor.
struct LoopingBuffer {
    beginning: SamplesBuffer,
    current: SamplesBuffer,
}

impl LoopingBuffer {
    fn new(buffer: SamplesBuffer) -> Self {
        Self {
            beginning: buffer.clone(),
            current: buffer,
        }
    }
}

impl Iterator for LoopingBuffer {
    type Item = f32;

    fn next(&mut self) -> Option<Self::Item> {
        self.current.next().or_else(|| {
            self.current = self.beginning.clone();
            self.current.next()
        })
    }
}

impl Source for LoopingBuffer {
    fn current_span_len(&self) -> Option<usize> {
        None
    }
    fn channels(&self) -> NonZeroU16 {
        self.beginning.channels()
    }
    fn sample_rate(&self) -> NonZeroU32 {
        self.beginning.sample_rate()
    }
    fn total_duration(&self) -> Option<Duration> {
        None
    }

    fn try_seek(&mut self, position: Duration) -> Result<(), SeekError> {
        self.current = self.beginning.clone();
        self.current.try_seek(position)
    }
}

pub struct Playback {
    player: Player,
    _device: MixerDeviceSink,
    clock: PlaybackClock,
}

impl Playback {
    pub fn preview_tab(
        steps: impl IntoIterator<Item = (f64, Vec<u8>)>,
        bpm: i32,
        tone: GuitarTone,
    ) -> Result<Self, String> {
        let prepared = soundfont::render_tab_preview(steps, bpm, tone)?;
        Self::start(prepared, 0.75)
    }

    pub fn start(prepared: PreparedTrack, volume: f32) -> Result<Self, String> {
        validate_volume(volume)?;
        let device = DeviceSinkBuilder::open_default_sink().map_err(|error| error.to_string())?;
        let player = Player::connect_new(device.mixer());
        player.set_volume(volume);
        let source = SamplesBuffer::new(prepared.channels, prepared.sample_rate, prepared.samples);
        let clock = PlaybackClock {
            start: prepared.start_seconds,
            end: prepared.end_seconds,
            output_duration: source
                .total_duration()
                .expect("PCM has a finite duration")
                .as_secs_f64(),
            looping: prepared.looping,
        };
        if prepared.looping {
            player.append(LoopingBuffer::new(source));
        } else {
            player.append(source);
        }
        Ok(Self {
            player,
            _device: device,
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
        self.player.set_volume(volume);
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
        let playback = track.prepare(0.75, Some((0.25, 1.75))).unwrap();
        let rate = playback.sample_rate.get() as usize;
        let duration = playback.samples.len() as f64 / rate as f64;
        assert!((duration - 2.0).abs() < 0.045, "{duration}");
        let crossings = playback.samples[rate / 2..rate * 3 / 2]
            .windows(2)
            .filter(|pair| pair[0] <= 0.0 && pair[1] > 0.0)
            .count();
        assert!((435..=445).contains(&crossings), "{crossings} Hz");
    }

    #[test]
    fn repeats_exact_pcm_boundary_and_maps_position_to_original_range() {
        let prepared = tone().prepare(1.0, Some((0.25, 0.75))).unwrap();
        let first = prepared.samples[..4].to_vec();
        let length = prepared.samples.len();
        let buffer = SamplesBuffer::new(prepared.channels, prepared.sample_rate, prepared.samples);
        let repeated: Vec<_> = LoopingBuffer::new(buffer).skip(length).take(4).collect();
        assert_eq!(first, repeated);
        let clock = PlaybackClock {
            start: 0.25,
            end: 0.75,
            output_duration: 0.5,
            looping: true,
        };
        assert_eq!(clock.source_position(0.25), 0.5);
        assert_eq!(clock.source_position(0.5), 0.25);
        assert_eq!(clock.source_position(30.25), 0.5);
    }

    #[test]
    fn seeking_inside_loop_keeps_the_original_repeat_boundary() {
        let buffer = SamplesBuffer::new(
            NonZeroU16::new(2).unwrap(),
            NonZeroU32::new(8_000).unwrap(),
            vec![0.0, 1.0, 2.0, 3.0, 4.0, 5.0],
        );
        let mut source = LoopingBuffer::new(buffer);
        source.try_seek(Duration::from_micros(250)).unwrap();
        assert_eq!(
            source.by_ref().take(6).collect::<Vec<_>>(),
            vec![4.0, 5.0, 0.0, 1.0, 2.0, 3.0]
        );
        source.try_seek(Duration::ZERO).unwrap();
        assert_eq!(source.next(), Some(0.0));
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
