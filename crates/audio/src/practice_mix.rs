use crate::{PlaybackClock, PreparedTrack};
use std::sync::atomic::{AtomicU32, Ordering};

pub(crate) struct BackingMix {
    pub backing_gain: std::sync::Arc<AtomicU32>,
    pub sync_offset: f64,
    pub bpm: i32,
    pub click: Option<ClickTrack>,
    pub guide: Option<(PreparedTrack, f32)>,
}

pub(crate) struct ClickTrack {
    beats: u8,
    normal: Vec<f32>,
    accent: Vec<f32>,
}

impl ClickTrack {
    pub(crate) fn new(rate: u32, beats: u8, gain: f32) -> Self {
        Self {
            beats,
            normal: woodblock(rate, 920.0, 0.72 * f64::from(gain)),
            accent: woodblock(rate, 1320.0, 0.92 * f64::from(gain)),
        }
    }

    pub(crate) fn sample(&self, frame: u64, first_beat_frame: f64, frames_per_beat: f64) -> f32 {
        let frame = frame as f64;
        if frame < first_beat_frame.round() {
            return 0.0;
        }
        let beat = ((frame + 0.5 - first_beat_frame) / frames_per_beat)
            .floor()
            .max(0.0);
        let click_start = (first_beat_frame + beat * frames_per_beat).round();
        let sample = (frame - click_start).max(0.0) as usize;
        let wave = if (beat as u64).is_multiple_of(u64::from(self.beats)) {
            &self.accent
        } else {
            &self.normal
        };
        wave.get(sample).copied().unwrap_or_default()
    }
}

fn woodblock(rate: u32, frequency: f64, amplitude: f64) -> Vec<f32> {
    (0..rate * 48 / 1000)
        .map(|frame| {
            let t = f64::from(frame) / f64::from(rate);
            let phase = std::f64::consts::TAU * frequency * t;
            let attack = (t / 0.0005).min(1.0);
            let body = 0.72 * phase.sin() + 0.28 * (phase * 2.38).sin();
            let mallet = 0.35 * (phase * 3.85).sin() * (-t * 420.0).exp();
            (amplitude * attack * (body * (-t * 92.0).exp() + mallet)).clamp(-1.0, 1.0) as f32
        })
        .collect()
}

impl BackingMix {
    pub(crate) fn sample(
        &self,
        backing: f32,
        frame: u64,
        channel: usize,
        channels: usize,
        rate: u32,
        clock: PlaybackClock,
        speed: f32,
    ) -> f32 {
        let output_frames = clock.output_duration * f64::from(rate);
        let source_to_frames = output_frames / (clock.end - clock.start);
        let first = (self.sync_offset - clock.start) * source_to_frames;
        let frames_per_beat = 60.0 / f64::from(self.bpm) * source_to_frames;
        let click = self
            .click
            .as_ref()
            .map_or(0.0, |click| click.sample(frame, first, frames_per_beat));
        let guide = self.guide.as_ref().map_or(0.0, |(guide, volume)| {
            // The guitar is rendered at the effective tempo, so the same source-time mapping
            // works after a seek or when the A–B loop returns to its first output frame.
            let elapsed = (frame as f64 - first) / source_to_frames / f64::from(speed);
            if elapsed < 0.0 {
                return 0.0;
            }
            let index = elapsed * f64::from(guide.sample_rate.get());
            let frame = index as usize;
            let fraction = index.fract() as f32;
            let width = usize::from(guide.channels.get());
            let read = |frame: usize| {
                let offset = frame * width;
                let left = guide.samples.get(offset).copied().unwrap_or_default();
                let right = guide
                    .samples
                    .get(offset + width - 1)
                    .copied()
                    .unwrap_or_default();
                if channels == 1 {
                    (left + right) * 0.5
                } else if channel == 0 {
                    left
                } else {
                    right
                }
            };
            let left = read(frame);
            (left + (read(frame + 1) - left) * fraction) * volume
        });
        let gain = f32::from_bits(self.backing_gain.load(Ordering::Relaxed));
        (backing * gain + click + guide).clamp(-1.0, 1.0)
    }
}
