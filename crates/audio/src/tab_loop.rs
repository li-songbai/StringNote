use crate::PreparedTrack;
use rodio::Source;
use std::{num::{NonZeroU16, NonZeroU32}, sync::{Arc, Mutex}, time::Duration};

struct Take {
    revision: u32,
    samples: Vec<f32>,
    mix: Option<crate::practice_mix::TabMix>,
}

struct Change {
    start: u64,
    frames: u64,
    revision: u32,
}

#[derive(Default)]
struct State {
    requested: u32,
    pending: Option<Take>,
    changes: Vec<Change>,
}

pub(super) struct TabLoopControl {
    state: Arc<Mutex<State>>,
    channels: NonZeroU16,
    rate: NonZeroU32,
}

impl TabLoopControl {
    pub(super) fn new(prepared: PreparedTrack, looping: bool) -> (Self, impl Source<Item = f32> + Send + 'static) {
        let channels = prepared.channels;
        let rate = prepared.sample_rate;
        let state = Arc::new(Mutex::new(State {
            changes: vec![Change {
                start: 0,
                frames: (prepared.samples.len() / usize::from(channels.get())) as u64,
                revision: 0,
            }],
            ..State::default()
        }));
        let source = TabLoopSource {
            state: Arc::clone(&state), channels, rate, samples: prepared.samples,
            mix: prepared.tab_mix, looping,
            offset: 0, frames: 0,
        };
        (Self { state, channels, rate }, source)
    }

    pub(super) fn request(&self, revision: u32) -> bool {
        let mut state = self.state.lock().unwrap_or_else(|e| e.into_inner());
        if revision <= state.requested {
            return false;
        }
        state.requested = revision;
        state.pending = None;
        true
    }

    pub(super) fn queue(&self, revision: u32, track: PreparedTrack) {
        let mut state = self.state.lock().unwrap_or_else(|e| e.into_inner());
        if revision == state.requested && track.channels == self.channels && track.sample_rate == self.rate {
            state.pending = Some(Take { revision, samples: track.samples, mix: track.tab_mix });
        }
    }

    pub(super) fn position(&self, seconds: f64) -> (f64, u32) {
        let frame = (seconds * f64::from(self.rate.get())).round() as u64;
        let mut state = self.state.lock().unwrap_or_else(|e| e.into_inner());
        let index = state.changes.partition_point(|change| change.start <= frame).saturating_sub(1);
        state.changes.drain(..index);
        let change = &state.changes[0];
        let in_cycle = frame.saturating_sub(change.start) % change.frames;
        (in_cycle as f64 / change.frames as f64, change.revision)
    }
}

struct TabLoopSource {
    state: Arc<Mutex<State>>,
    channels: NonZeroU16,
    rate: NonZeroU32,
    samples: Vec<f32>,
    mix: Option<crate::practice_mix::TabMix>,
    looping: bool,
    offset: usize,
    frames: u64,
}

impl Iterator for TabLoopSource {
    type Item = f32;

    fn next(&mut self) -> Option<f32> {
        if self.offset == self.samples.len() {
            if !self.looping { return None; }
            self.frames += (self.samples.len() / usize::from(self.channels.get())) as u64;
            let mut state = self.state.lock().unwrap_or_else(|e| e.into_inner());
            if let Some(take) = state.pending.take() {
                self.samples = take.samples;
                self.mix = take.mix;
                state.changes.push(Change { start: self.frames, revision: take.revision,
                    frames: (self.samples.len() / usize::from(self.channels.get())) as u64 });
            }
            self.offset = 0;
        }
        let sample = self.samples[self.offset];
        let sample = self.mix.as_ref().map_or(sample, |mix| {
            mix.sample(self.offset / usize::from(self.channels.get()), sample)
        });
        self.offset += 1;
        Some(sample)
    }
}

impl Source for TabLoopSource {
    fn current_span_len(&self) -> Option<usize> { None }
    fn channels(&self) -> NonZeroU16 { self.channels }
    fn sample_rate(&self) -> NonZeroU32 { self.rate }
    fn total_duration(&self) -> Option<Duration> { None }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn track(samples: Vec<f32>) -> PreparedTrack {
        PreparedTrack {
            tab_mix: None,
            channels: NonZeroU16::new(1).unwrap(),
            sample_rate: NonZeroU32::new(8).unwrap(),
            end_seconds: samples.len() as f64 / 8.0,
            start_seconds: 0.0,
            clipped_end: false,
            samples,
        }
    }

    #[test]
    fn takes_latest_replacement_at_cycle_boundary() {
        let (control, mut source) = TabLoopControl::new(track(vec![1.0, 2.0, 3.0, 4.0]), true);
        assert_eq!(source.next(), Some(1.0));
        assert!(control.request(1));
        assert!(control.request(2));
        control.queue(2, track(vec![5.0, 6.0]));
        control.queue(1, track(vec![7.0]));
        assert_eq!(source.by_ref().take(6).collect::<Vec<_>>(), [2.0, 3.0, 4.0, 5.0, 6.0, 5.0]);
        assert_eq!(control.position(3.0 / 8.0), (0.75, 0));
        assert_eq!(control.position(4.0 / 8.0), (0.0, 2));
        assert_eq!(control.position(5.0 / 8.0), (0.5, 2));
        assert_eq!(control.position(6.0 / 8.0), (0.0, 2));
    }
}
