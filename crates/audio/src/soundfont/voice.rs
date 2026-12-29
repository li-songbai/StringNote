use super::{BEND_RANGE, MELODY_CHANNELS, SAMPLE_RATE};
use crate::tab_expression::pitch_at;
use rustysynth::Synthesizer;
use stringnote_score::{TabPitchEffect, TabPlaybackLink};

#[derive(Clone, Copy)]
pub(super) struct StringVoice {
    pub(super) channel: i32,
    pub(super) key: i32,
    pub(super) pitch: i32,
    pub(super) link: TabPlaybackLink,
    pub(super) let_ring: bool,
    pub(super) bend: f64,
}

pub(super) struct PitchMotion {
    pub(super) effect: Option<TabPitchEffect>,
    pub(super) origin: f64,
    pub(super) base: f64,
    pub(super) start: usize,
    pub(super) duration: usize,
    pub(super) transition: usize,
    pub(super) last: f64,
}

impl PitchMotion {
    pub(super) fn at(&self, frame: usize) -> f64 {
        let frame = frame.saturating_sub(self.start);
        let progress = (frame as f64 / self.duration.max(1) as f64).min(1.0);
        let seconds = frame as f64 / f64::from(SAMPLE_RATE);
        let target = self.base
            + self
                .effect
                .as_ref()
                .map_or(0.0, |effect| pitch_at(effect, progress, seconds));
        if self.transition == 0 {
            return target;
        }
        let blend = (frame as f64 / self.transition as f64).min(1.0);
        self.origin + (target - self.origin) * blend
    }
}

pub(super) fn bend(synth: &mut Synthesizer, channel: i32, semitones: f64) {
    let value = (8192.0 + semitones * 8192.0 / f64::from(BEND_RANGE))
        .round()
        .clamp(0.0, 16383.0) as i32;
    synth.process_midi_message(channel, 0xE0, value & 127, value >> 7);
}

pub(super) fn release(synth: &mut Synthesizer, voice: &mut Option<StringVoice>, fast_damp: bool) {
    if let Some(voice) = voice.take() {
        if fast_damp {
            // Soft-choke CC11 (~-18 dB) before note_off so palm-mutes, rests, and dead strings
            // damp tightly without an instantaneous mid-waveform drop to zero (step click).
            synth.process_midi_message(voice.channel, 0xB0, 11, 16);
        }
        synth.note_off(voice.channel, voice.key);
    }
}

pub(super) fn allocate_channel(cursor: &mut usize, voices: &[Option<StringVoice>; 6]) -> i32 {
    for _ in 0..MELODY_CHANNELS.len() {
        let candidate = MELODY_CHANNELS[*cursor % MELODY_CHANNELS.len()];
        *cursor = (*cursor + 1) % MELODY_CHANNELS.len();
        if !voices.iter().any(|voice| voice.is_some_and(|v| v.channel == candidate)) {
            return candidate;
        }
    }
    let fallback = MELODY_CHANNELS[*cursor % MELODY_CHANNELS.len()];
    *cursor = (*cursor + 1) % MELODY_CHANNELS.len();
    fallback
}
