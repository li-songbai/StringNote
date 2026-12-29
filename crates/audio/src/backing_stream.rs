use crate::{PlaybackClock, practice_mix::BackingMix};
use rodio::{Decoder, Source, source::SeekError};
use std::{
    fs::File,
    io::{self, BufReader, Cursor, Read, Seek},
    num::{NonZeroU16, NonZeroU32},
    path::{Path, PathBuf},
    sync::{
        Arc,
        atomic::{AtomicBool, AtomicU64, Ordering},
        mpsc::{self, Receiver, SyncSender},
    },
    thread,
    time::Duration,
};
use wsola::{Error, TimeStretch};

const INPUT_FRAMES: usize = 4096;
const QUEUED_BLOCKS: usize = 3;
const MAX_TRACK_DURATION_SECS: u64 = 24 * 60 * 60;
trait AudioInput: Read + Seek + Send + Sync {}
impl<T: Read + Seek + Send + Sync> AudioInput for T {}
type AudioDecoder = Decoder<Box<dyn AudioInput>>;

#[derive(Clone)]
enum Media {
    Bytes(Arc<[u8]>),
    File(PathBuf),
}

#[derive(Clone)]
pub struct Track {
    media: Media,
    channels: NonZeroU16,
    sample_rate: NonZeroU32,
    frames: u64,
}

fn decoder(media: &Media) -> Result<AudioDecoder, String> {
    let (input, length): (Box<dyn AudioInput>, _) = match media {
        Media::Bytes(bytes) => (Box::new(Cursor::new(Arc::clone(bytes))), bytes.len() as u64),
        Media::File(path) => {
            let file = File::open(path).map_err(|error| error.to_string())?;
            let length = file.metadata().map_err(|error| error.to_string())?.len();
            (Box::new(BufReader::new(file)), length)
        }
    };
    Decoder::builder()
        .with_data(input)
        .with_byte_len(length)
        .with_seekable(true)
        .build()
        .map_err(|error| error.to_string())
}

impl Track {
    pub fn decode(bytes: Arc<[u8]>) -> Result<Self, String> {
        Self::inspect(Media::Bytes(bytes))
    }

    pub fn open(path: &Path) -> Result<Self, String> {
        Self::inspect(Media::File(path.to_owned()))
    }

    fn inspect(media: Media) -> Result<Self, String> {
        let mut reader = decoder(&media)?;
        let channels = reader.channels();
        let sample_rate = reader.sample_rate();
        if channels.get() > 2 || !(8_000..=192_000).contains(&sample_rate.get()) {
            return Err("伴奏须为单声道或立体声，采样率须在 8–192 kHz。".into());
        }
        let max_frames = u64::from(sample_rate.get()).saturating_mul(MAX_TRACK_DURATION_SECS);
        let frames = if let Some(duration) = reader.total_duration() {
            let secs = duration.as_secs_f64();
            if !secs.is_finite() || secs < 0.0 || secs > MAX_TRACK_DURATION_SECS as f64 {
                return Err("伴奏时长超出支持范围。".into());
            }
            if reader.next().is_none() {
                return Err("伴奏没有可解码的音频。".into());
            }
            ((secs * f64::from(sample_rate.get())).round() as u64).min(max_frames)
        } else {
            // Some containers omit duration. Count decoded samples without holding the PCM.
            let max_samples = max_frames.saturating_mul(u64::from(channels.get()));
            let mut counted = 0_u64;
            for _ in reader {
                counted += 1;
                if counted > max_samples {
                    return Err("伴奏时长超出支持范围。".into());
                }
            }
            counted / u64::from(channels.get())
        };
        if frames == 0 {
            return Err("伴奏没有可解码的音频。".into());
        }
        Ok(Self {
            media,
            channels,
            sample_rate,
            frames,
        })
    }

    pub fn duration(&self) -> f64 {
        self.frames as f64 / f64::from(self.sample_rate.get())
    }

    #[cfg(test)]
    pub(crate) fn prepare(
        &self,
        speed: f32,
        range: Option<(f64, f64)>,
    ) -> Result<BackingStream, String> {
        self.prepare_at(
            speed,
            range,
            None,
            #[cfg(any(test, feature = "test-support"))]
            None,
        )
        .map(|(stream, _, _)| stream)
    }

    pub(crate) fn prepare_at(
        &self,
        speed: f32,
        range: Option<(f64, f64)>,
        initial_position: Option<f64>,
        #[cfg(any(test, feature = "test-support"))] owner_counter: Option<
            Arc<std::sync::atomic::AtomicUsize>,
        >,
    ) -> Result<(BackingStream, Arc<AtomicU64>, f64), String> {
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
        let initial_seconds = if let Some(seconds) = initial_position {
            if !seconds.is_finite() {
                return Err("跳转位置无效。".into());
            }
            seconds.clamp(start, (end - 0.001_f64.min((end - start) / 2.0)).max(start))
        } else {
            start
        };
        let rate = f64::from(self.sample_rate.get());
        let (start_seconds, end_seconds) = (start, end);
        let start = (start_seconds * rate).round() as u64;
        let end = (end_seconds * rate).round() as u64;
        let output_frames = ((end - start) as f64 / f64::from(speed)).round() as u64;
        let initial_output = if initial_seconds <= start_seconds || end_seconds <= start_seconds {
            0
        } else {
            let fraction = (initial_seconds - start_seconds) / (end_seconds - start_seconds);
            let target = (output_frames as f64 * fraction).round() as u64;
            if range.is_some() {
                target % output_frames.max(1)
            } else {
                target.min(output_frames)
            }
        };
        let initial_fraction = if output_frames == 0 {
            0.0
        } else {
            initial_output as f64 / output_frames as f64
        };
        let source_frame = start + ((end - start) as f64 * initial_fraction).round() as u64;
        let remaining_output = output_frames.saturating_sub(initial_output);
        let config = StreamConfig {
            track: self.clone(),
            start,
            end,
            start_seconds,
            end_seconds,
            speed,
            output_frames,
            looping: range.is_some(),
            #[cfg(any(test, feature = "test-support"))]
            owner_counter,
        };
        let cancel = Arc::new(AtomicBool::new(false));
        let queue = spawn_producer(&config, source_frame, remaining_output, Arc::clone(&cancel))?;
        let block = if remaining_output == 0 {
            Vec::new().into_iter()
        } else {
            queue
                .recv()
                .map_err(|_| "伴奏没有可播放的音频。")?
                .into_iter()
        };
        let initial_offset_nanos = ((initial_output as f64 / rate) * 1_000_000_000.0).round() as u64;
        let position_offset_nanos = Arc::new(AtomicU64::new(initial_offset_nanos));
        let stream = BackingStream {
            config,
            queue,
            block,
            mix: None,
            sample_position: initial_output.saturating_mul(u64::from(self.channels.get())),
            position_offset_nanos: Arc::clone(&position_offset_nanos),
            cancel,
        };
        Ok((stream, position_offset_nanos, initial_seconds))
    }
}

#[derive(Clone)]
struct StreamConfig {
    track: Track,
    start: u64,
    end: u64,
    start_seconds: f64,
    end_seconds: f64,
    speed: f32,
    output_frames: u64,
    looping: bool,
    #[cfg(any(test, feature = "test-support"))]
    owner_counter: Option<Arc<std::sync::atomic::AtomicUsize>>,
}

pub(crate) struct BackingStream {
    config: StreamConfig,
    queue: Receiver<Vec<f32>>,
    block: std::vec::IntoIter<f32>,
    mix: Option<BackingMix>,
    sample_position: u64,
    position_offset_nanos: Arc<AtomicU64>,
    cancel: Arc<AtomicBool>,
}

impl Drop for BackingStream {
    fn drop(&mut self) {
        self.cancel.store(true, Ordering::Relaxed);
    }
}

impl BackingStream {
    pub(crate) fn set_mix(&mut self, mix: BackingMix) {
        self.mix = Some(mix);
    }

    pub(crate) fn clock(&self) -> PlaybackClock {
        let rate = f64::from(self.sample_rate().get());
        PlaybackClock {
            start: self.config.start_seconds,
            end: self.config.end_seconds,
            output_duration: self.config.output_frames as f64 / rate,
            looping: self.config.looping,
        }
    }
}

impl Iterator for BackingStream {
    type Item = f32;

    fn next(&mut self) -> Option<f32> {
        if self.block.len() == 0 {
            self.block = self.queue.recv().ok()?.into_iter();
        }
        let sample = self.block.next()?;
        let Some(mix) = &self.mix else {
            return Some(sample);
        };
        let channels = u64::from(self.channels().get());
        let frame = self.sample_position / channels;
        let frame = if self.config.looping {
            frame % self.config.output_frames
        } else {
            frame
        };
        let value = mix.sample(
            sample,
            crate::practice_mix::MixSampleContext {
                frame,
                channel: (self.sample_position % channels) as usize,
                channels: channels as usize,
                rate: self.sample_rate().get(),
                clock: self.clock(),
                speed: self.config.speed,
            },
        );
        self.sample_position += 1;
        Some(value)
    }
}

impl Source for BackingStream {
    fn current_span_len(&self) -> Option<usize> {
        None
    }
    fn channels(&self) -> NonZeroU16 {
        self.config.track.channels
    }
    fn sample_rate(&self) -> NonZeroU32 {
        self.config.track.sample_rate
    }
    fn total_duration(&self) -> Option<Duration> {
        (!self.config.looping).then(|| Duration::from_secs_f64(self.clock().output_duration))
    }

    fn try_seek(&mut self, position: Duration) -> Result<(), SeekError> {
        let output = (position.as_secs_f64() * f64::from(self.sample_rate().get())).round() as u64;
        let output = if self.config.looping {
            output % self.config.output_frames
        } else {
            output.min(self.config.output_frames)
        };
        let fraction = output as f64 / self.config.output_frames as f64;
        let source = self.config.start
            + ((self.config.end - self.config.start) as f64 * fraction).round() as u64;
        let remaining = self.config.output_frames.saturating_sub(output);
        let cancel = Arc::new(AtomicBool::new(false));
        let queue = spawn_producer(&self.config, source, remaining, Arc::clone(&cancel))
            .map_err(|error| SeekError::Other(Arc::new(io::Error::other(error))))?;
        let block = if remaining == 0 {
            Vec::new()
        } else {
            queue.recv().map_err(|_| {
                SeekError::Other(Arc::new(io::Error::other("无法读取跳转位置的音频。")))
            })?
        };
        self.cancel.store(true, Ordering::Relaxed);
        self.cancel = cancel;
        self.queue = queue;
        self.block = block.into_iter();
        self.sample_position = output.saturating_mul(u64::from(self.channels().get()));
        self.position_offset_nanos.store(0, Ordering::Release);
        Ok(())
    }
}

#[cfg(any(test, feature = "test-support"))]
static ACTIVE_BACKING_STREAMS: std::sync::atomic::AtomicUsize =
    std::sync::atomic::AtomicUsize::new(0);

#[cfg(any(test, feature = "test-support"))]
pub fn active_backing_streams() -> usize {
    ACTIVE_BACKING_STREAMS.load(Ordering::Acquire)
}

#[cfg(any(test, feature = "test-support"))]
struct ActiveStreamGuard {
    owner: Option<Arc<std::sync::atomic::AtomicUsize>>,
}

#[cfg(any(test, feature = "test-support"))]
impl ActiveStreamGuard {
    fn enter(owner: Option<Arc<std::sync::atomic::AtomicUsize>>) -> Self {
        ACTIVE_BACKING_STREAMS.fetch_add(1, Ordering::AcqRel);
        if let Some(counter) = &owner {
            counter.fetch_add(1, Ordering::AcqRel);
        }
        Self { owner }
    }
}

#[cfg(any(test, feature = "test-support"))]
impl Drop for ActiveStreamGuard {
    fn drop(&mut self) {
        if let Some(counter) = &self.owner {
            counter.fetch_sub(1, Ordering::AcqRel);
        }
        ACTIVE_BACKING_STREAMS.fetch_sub(1, Ordering::AcqRel);
    }
}

fn spawn_producer(
    config: &StreamConfig,
    frame: u64,
    output_frames: u64,
    cancel: Arc<AtomicBool>,
) -> Result<Receiver<Vec<f32>>, String> {
    let reader = open_at(&config.track, frame, &cancel)?;
    let stretch = if config.speed == 1.0 {
        None
    } else {
        let mut effect = TimeStretch::new(config.track.sample_rate, config.track.channels)
            .map_err(|error| error.to_string())?;
        effect.set_tempo(config.speed);
        Some(effect)
    };
    let config = config.clone();
    let (sender, queue) = mpsc::sync_channel(QUEUED_BLOCKS);
    #[cfg(any(test, feature = "test-support"))]
    let stream_guard = ActiveStreamGuard::enter(config.owner_counter.clone());
    thread::Builder::new()
        .name("stringnote-backing".into())
        .spawn(move || {
            #[cfg(any(test, feature = "test-support"))]
            let _stream_guard = stream_guard;
            let mut reader = reader;
            let mut frame = frame;
            let mut output_frames = output_frames;
            let mut stretch = stretch;
            loop {
                if cancel.load(Ordering::Relaxed)
                    || !produce_segment(
                        &mut reader,
                        &config,
                        frame,
                        output_frames,
                        stretch.as_mut(),
                        &sender,
                        &cancel,
                    )
                    || !config.looping
                    || cancel.load(Ordering::Relaxed)
                {
                    break;
                }
                if let Some(effect) = &mut stretch {
                    effect.reset();
                }
                let Ok(reopened) = open_at(&config.track, config.start, &cancel) else {
                    break;
                };
                reader = reopened;
                frame = config.start;
                output_frames = config.output_frames;
            }
        })
        .map_err(|error| error.to_string())?;
    Ok(queue)
}

fn open_at(track: &Track, frame: u64, cancel: &AtomicBool) -> Result<AudioDecoder, String> {
    let mut reader = decoder(&track.media)?;
    if frame > 0 && frame < track.frames {
        let rate = u64::from(track.sample_rate.get());
        let nanos = (frame % rate * 1_000_000_000).div_ceil(rate) as u32;
        let position = Duration::new(frame / rate, nanos);
        if reader.try_seek(position).is_err() {
            // Some containers cannot seek. Reopen from the beginning with a bounded-memory skip.
            reader = decoder(&track.media)?;
            let mut left = frame
                .checked_mul(u64::from(track.channels.get()))
                .ok_or("伴奏跳转位置超出范围。")?;
            let step = (INPUT_FRAMES * usize::from(track.channels.get())) as u64;
            while left > 0 {
                if cancel.load(Ordering::Relaxed) {
                    return Err("伴奏播放已取消。".into());
                }
                let chunk = left.min(step) as usize;
                let skipped = reader.by_ref().take(chunk).count();
                if skipped != chunk {
                    return Err("无法跳转到伴奏指定位置。".into());
                }
                left -= skipped as u64;
            }
        }
    }
    Ok(reader)
}

fn produce_segment(
    reader: &mut AudioDecoder,
    config: &StreamConfig,
    frame: u64,
    output_frames: u64,
    mut stretch: Option<&mut TimeStretch>,
    sender: &SyncSender<Vec<f32>>,
    cancel: &AtomicBool,
) -> bool {
    let channels = usize::from(config.track.channels.get());
    let Some(mut input_left) = config.end.saturating_sub(frame).checked_mul(channels as u64) else {
        return false;
    };
    let Some(mut output_left) = output_frames.checked_mul(channels as u64) else {
        return false;
    };
    let chunk_size = INPUT_FRAMES * channels;
    let mut input = Vec::with_capacity(chunk_size);
    let mut output = stretch.as_ref().map_or_else(Vec::new, |effect| {
        vec![0.0; effect.min_output_buff_size() * 4]
    });
    while input_left > 0 && output_left > 0 {
        if cancel.load(Ordering::Relaxed) {
            return false;
        }
        let count = input_left.min(chunk_size as u64) as usize;
        input.clear();
        input.extend(reader.by_ref().take(count));
        if input.is_empty() {
            break;
        }
        let read = input.len();
        input_left -= read as u64;
        input.truncate(read - read % channels);
        if let Some(effect) = stretch.as_deref_mut() {
            effect.push(&input);
            if !drain(effect, &mut output, &mut output_left, sender) {
                return false;
            }
        } else if !send_chunk(&input, &mut output_left, sender) {
            return false;
        }
        if read < count {
            break;
        }
    }
    if let Some(effect) = stretch {
        effect.set_draining();
        if !drain(effect, &mut output, &mut output_left, sender) {
            return false;
        }
    }
    // Keep the output clock and loop boundary sample-aligned when WSOLA's final hop is short.
    // An early decoder EOF ends playback instead of padding corrupt or overstated media.
    if input_left == 0 && output_left > 0 {
        output.resize(chunk_size, 0.0);
        output.fill(0.0);
        while output_left > 0 {
            if !send_chunk(&output, &mut output_left, sender) {
                return false;
            }
        }
    }
    input_left == 0 || output_left == 0
}

fn drain(
    effect: &mut TimeStretch,
    buffer: &mut [f32],
    remaining: &mut u64,
    sender: &SyncSender<Vec<f32>>,
) -> bool {
    while *remaining > 0 {
        match effect.pull(buffer) {
            Ok(0) | Err(Error::NotEnoughInput) => break,
            Ok(length) => {
                if !send_chunk(&buffer[..length], remaining, sender) {
                    return false;
                }
            }
            Err(_) => return false,
        }
    }
    true
}

fn send_chunk(samples: &[f32], remaining: &mut u64, sender: &SyncSender<Vec<f32>>) -> bool {
    let count = (*remaining).min(samples.len() as u64) as usize;
    *remaining -= count as u64;
    count == 0 || sender.send(samples[..count].to_vec()).is_ok()
}
