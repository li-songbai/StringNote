use crate::{PlaybackClock, PreparedTrack, SharedGuideSlot};
use std::sync::{
    Arc,
    atomic::{AtomicU32, Ordering},
};

pub(crate) struct BackingMix {
    pub backing_gain: Arc<AtomicU32>,
    pub sync_offset: f64,
    pub bpm: i32,
    pub click: Option<(ClickTrack, Arc<AtomicU32>)>,
    pub guide: Option<(SharedGuideSlot, Arc<AtomicU32>)>,
}

pub(crate) struct ClickTrack {
    beats: u8,
    normal: Vec<f32>,
    accent: Vec<f32>,
}

impl ClickTrack {
    pub(crate) fn new(rate: u32, beats: u8, gain: f32) -> Self {
        // Calibrated woodblock reference amplitudes (matches Web Audio woodblockSamples)
        // so metronome loudness aligns across practice backing, standalone click, and daily drill.
        Self {
            beats,
            normal: woodblock(rate, 920.0, 0.37 * f64::from(gain)),
            accent: woodblock(rate, 1320.0, 0.48 * f64::from(gain)),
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

// Keep only the beat positions. Baking the guitar and metronome into a single
// waveform prevented either fader from working during TAB playback.
pub(super) struct TabMix {
    settings: crate::TabClick,
    beats: Vec<(usize, bool)>,
    sounds: ClickTrack,
}

impl TabMix {
    pub(super) fn sample(&self, frame: usize, guitar: f32) -> f32 {
        let guitar = if guitar.is_finite() { guitar } else { 0.0 };
        let guitar = guitar * f32::from_bits(self.settings.guitar_gain.load(Ordering::Relaxed));
        let index = self.beats.partition_point(|&(start, _)| start <= frame);
        if index == 0 { return guitar.clamp(-1.0, 1.0); }
        let (start, accent) = self.beats[index - 1];
        let sound = if accent { &self.sounds.accent } else { &self.sounds.normal };
        let click = sound.get(frame - start).copied().unwrap_or_default();
        let mixed = guitar + click * f32::from_bits(self.settings.click_gain.load(Ordering::Relaxed));
        if mixed.is_finite() { mixed.clamp(-1.0, 1.0) } else { 0.0 }
    }
}

pub(super) fn mix_tab_clicks(
    track: &mut PreparedTrack,
    steps: &[stringnote_score::TabPlaybackStep],
    bpm: f64,
    settings: &crate::TabClick,
) {
    let rate = track.sample_rate.get();
    let frames_per_quarter = f64::from(rate) * 60.0 / bpm;
    let frames = track.samples.len() / usize::from(track.channels.get());
    let mut positions = Vec::new();
    let mut begin_beat = 0.0;
    for bar_steps in steps.chunk_by(|a, b| a.visit == b.visit) {
        let first = bar_steps.first().unwrap();
        let end_beat = begin_beat + bar_steps.iter().map(|step| step.quarter_beats).sum::<f64>();
        let (beats, unit) = settings.meters.get(first.bar).copied()
            .filter(|&(beats, unit)| beats > 0 && unit > 0).unwrap_or((4, 4));
        let start = (begin_beat * frames_per_quarter).round();
        let end = (end_beat * frames_per_quarter).round().min(frames as f64);
        let period = frames_per_quarter * 4.0 / f64::from(unit);
        for beat in 0..frames {
            let frame = (start + beat as f64 * period).round();
            if frame >= end { break; }
            positions.push((frame as usize, beat.is_multiple_of(usize::from(beats))));
        }
        begin_beat = end_beat;
    }
    track.tab_mix = Some(TabMix {
        settings: settings.clone(), beats: positions, sounds: ClickTrack::new(rate, 4, 1.0),
    });
}

#[test]
fn live_tab_levels_are_independent_and_one_shot_ends() {
    use std::sync::Arc;
    let guitar_gain = Arc::new(AtomicU32::new(0));
    let click_gain = Arc::new(AtomicU32::new(1f32.to_bits()));
    let track = PreparedTrack {
        channels: 1.try_into().unwrap(), sample_rate: 48000.try_into().unwrap(),
        samples: Arc::from(vec![0.5; 400]), start_seconds: 0.0, end_seconds: 400.0 / 48000.0,
        clipped_end: false,
        tab_mix: Some(TabMix {
            settings: crate::TabClick {
                meters: vec![], guitar_gain: guitar_gain.clone(), click_gain: click_gain.clone(),
            },
            beats: vec![(0, true)], sounds: ClickTrack::new(48000, 4, 1.0),
        }),
    };
    let (_, mut source) = crate::tab_loop::TabLoopControl::new(
        track,
        false,
        0,
        Arc::new(std::sync::atomic::AtomicU64::new(0)),
    );
    assert!(source.by_ref().take(100).map(f32::abs).sum::<f32>() > 1.0);
    click_gain.store(0, Ordering::Relaxed);
    assert_eq!(source.next(), Some(0.0));
    guitar_gain.store(0.5f32.to_bits(), Ordering::Relaxed);
    assert_eq!(source.next(), Some(0.25));
    assert_eq!(source.count(), 298);
}

fn metronome_beat_unit(beats: u8) -> u8 {
    if beats == 6 { 8 } else { 4 }
}

pub(super) fn metronome_measure(rate: u32, bpm: i32, beats: u8) -> Vec<f32> {
    count_in_samples(rate, f64::from(bpm), beats, metronome_beat_unit(beats))
}

#[cfg(test)]
#[test]
fn standalone_metronome_matches_the_displayed_meter() {
    for (beats, period) in [(2, 16_000), (3, 16_000), (4, 16_000), (6, 8_000)] {
        let samples = metronome_measure(32_000, 120, beats);
        assert_eq!(samples.len(), usize::from(beats) * period);
        for beat in samples.chunks_exact(period) {
            assert!(beat[1..100].iter().any(|sample| sample.abs() > 0.01));
            assert!(beat[2_000..].iter().all(|sample| *sample == 0.0));
        }
    }
}

pub(super) fn count_in_samples(rate: u32, bpm: f64, beats: u8, unit: u8) -> Vec<f32> {
    if !bpm.is_finite() || bpm <= 0.0 || rate == 0 || beats == 0 || unit == 0 {
        return Vec::new();
    }
    let beats = beats.min(16);
    let unit = if matches!(unit, 1 | 2 | 4 | 8 | 16) { unit } else { 4 };
    let period = f64::from(rate) * 240.0 / (bpm * f64::from(unit));
    let max_frames = u64::from(rate).saturating_mul(30);
    let frames = ((period * f64::from(beats)).round().max(0.0) as u64).min(max_frames);
    let click = ClickTrack::new(rate, beats, 1.0);
    (0..frames)
        .map(|frame| click.sample(frame, 0.0, period))
        .collect()
}

#[cfg(test)]
#[test]
fn count_in_fills_one_measure_at_the_requested_beat_unit() {
    let rate = 48_000;
    for (beats, unit, period) in [(4, 4, 24_000), (6, 8, 12_000)] {
        let samples = count_in_samples(rate, 120.0, beats, unit);
        assert_eq!(samples.len(), usize::from(beats) * period);
        for beat in samples.chunks_exact(period) {
            assert!(beat[1..100].iter().any(|sample| sample.abs() > 0.01));
            assert!(beat[3_000..].iter().all(|sample| *sample == 0.0));
        }
    }
    assert!(count_in_samples(rate, f64::NAN, 4, 4).is_empty());
    assert!(count_in_samples(rate, 0.0, 4, 4).is_empty());
    let capped = count_in_samples(rate, 24.0, 255, 1);
    assert!(capped.len() <= (rate as usize) * 30);
    let bpm = 90.0 * 0.85;
    let samples = count_in_samples(rate, bpm, 6, 8);
    assert_eq!(samples.len(), (f64::from(rate) * 180.0 / bpm).round() as usize);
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

pub(crate) struct MixSampleContext {
    pub(crate) frame: u64,
    pub(crate) channel: usize,
    pub(crate) channels: usize,
    pub(crate) rate: u32,
    pub(crate) clock: PlaybackClock,
    pub(crate) speed: f32,
}

impl BackingMix {
    pub(crate) fn sample(&self, backing: f32, ctx: MixSampleContext) -> f32 {
        let MixSampleContext { frame, channel, channels, rate, clock, speed } = ctx;
        let output_frames = clock.output_duration * f64::from(rate);
        let source_to_frames = output_frames / (clock.end - clock.start);
        let first = (self.sync_offset - clock.start) * source_to_frames;
        let frames_per_beat = 60.0 / f64::from(self.bpm) * source_to_frames;
        let click = self
            .click
            .as_ref()
            .map_or(0.0, |(click, gain)| {
                let gain = f32::from_bits(gain.load(Ordering::Relaxed));
                if gain == 0.0 { return 0.0; }
                let period = frames_per_beat * 4.0 / f64::from(metronome_beat_unit(click.beats));
                click.sample(frame, first, period) * gain
            });
        let guide = self.guide.as_ref().map_or(0.0, |(slot, volume)| {
            let volume = f32::from_bits(volume.load(Ordering::Relaxed));
            if volume == 0.0 { return 0.0; }
            let Some(guide) = slot.get() else { return 0.0; };
            // The guitar is rendered at the effective tempo, so the same source-time mapping
            // works after a seek or when the A–B loop returns to its first output frame.
            let elapsed = (frame as f64 - first) / source_to_frames / f64::from(speed);
            if elapsed < 0.0 {
                return 0.0;
            }
            let rate = f64::from(guide.sample_rate.get());
            let origin = (guide.start_seconds * rate).round();
            let index = elapsed * rate - origin;
            let width = usize::from(guide.channels.get());
            let guide_frames = guide.samples.len() / width;
            if !index.is_finite() || index < 0.0 || index >= guide_frames as f64 {
                return 0.0;
            }
            let frame = index as usize;
            let fraction = index.fract() as f32;
            let read = |frame: usize| {
                let Some(offset) = frame.checked_mul(width) else {
                    return 0.0;
                };
                let left = guide.samples.get(offset).copied().unwrap_or_default();
                let right = guide
                    .samples
                    .get(offset.saturating_add(width - 1))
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
            let next = frame.checked_add(1).map(read).unwrap_or(0.0);
            (left + (next - left) * fraction) * volume
        });
        let backing = if backing.is_finite() { backing } else { 0.0 };
        let gain = f32::from_bits(self.backing_gain.load(Ordering::Relaxed));
        let mixed = backing * gain + click + guide;
        if mixed.is_finite() { mixed.clamp(-1.0, 1.0) } else { 0.0 }
    }
}
