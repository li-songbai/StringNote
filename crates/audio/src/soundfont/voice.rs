use super::{BEND_RANGE, MELODY_CHANNELS, SAMPLE_RATE, performance::StepTimbreProfile};
use crate::{
    dsp::filters::{Biquad, FilterKind},
    tab_expression::pitch_at,
};
use rustysynth::{SoundFont, Synthesizer, SynthesizerSettings};
use std::sync::Arc;
use stringnote_score::{TabPitchEffect, TabPlaybackLink};

#[derive(Clone, Copy)]
pub(super) struct StringVoice {
    pub(super) channel: i32,
    pub(super) key: i32,
    pub(super) pitch: i32,
    pub(super) link: TabPlaybackLink,
    pub(super) let_ring: bool,
    pub(super) bend: f64,
    pub(super) started_frame: usize,
    pub(super) damped: bool,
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

pub(super) struct DynamicTimbreFilter {
    lpf: [Biquad; 2],
    shelf: [Biquad; 2],
    bell: [Biquad; 2],
    active: StepTimbreProfile,
}

impl DynamicTimbreFilter {
    pub(super) fn new() -> Self {
        Self {
            lpf: [Biquad::identity(); 2],
            shelf: [Biquad::identity(); 2],
            bell: [Biquad::identity(); 2],
            active: StepTimbreProfile::NEUTRAL,
        }
    }

    pub(super) fn set_profile(&mut self, profile: StepTimbreProfile) {
        if (profile.lpf_hz - self.active.lpf_hz).abs() < 15.0
            && (profile.shelf_db - self.active.shelf_db).abs() < 0.05
            && (profile.bell_boost_db - self.active.bell_boost_db).abs() < 0.05
        {
            return;
        }
        let prev_lpf = self.active.lpf_hz < 17_500.0;
        let prev_shelf = self.active.shelf_db.abs() >= 0.05;
        let prev_bell = self.active.bell_boost_db >= 0.05;
        self.active = profile;
        for ch in 0..2 {
            if profile.lpf_hz < 17_500.0 {
                if !prev_lpf {
                    self.lpf[ch].reset();
                }
                self.lpf[ch].update(SAMPLE_RATE, profile.lpf_hz, 0.72, 0.0, FilterKind::LowPass);
            }
            if profile.shelf_db.abs() >= 0.05 {
                if !prev_shelf {
                    self.shelf[ch].reset();
                }
                self.shelf[ch].update(SAMPLE_RATE, 1_800.0, 0.75, profile.shelf_db, FilterKind::HighShelf);
            }
            if profile.bell_boost_db >= 0.05 {
                if !prev_bell {
                    self.bell[ch].reset();
                }
                self.bell[ch].update(SAMPLE_RATE, 3_200.0, 2.2, profile.bell_boost_db, FilterKind::Peaking);
            }
        }
    }

    pub(super) fn process_block(&mut self, left: &mut [f32], right: &mut [f32]) {
        if self.active.is_neutral() {
            return;
        }
        let use_lpf = self.active.lpf_hz < 17_500.0;
        let use_shelf = self.active.shelf_db.abs() >= 0.05;
        let use_bell = self.active.bell_boost_db >= 0.05;
        for (l, r) in left.iter_mut().zip(right.iter_mut()) {
            let mut vl = *l;
            let mut vr = *r;
            if use_lpf {
                vl = self.lpf[0].tick(vl);
                vr = self.lpf[1].tick(vr);
            }
            if use_shelf {
                vl = self.shelf[0].tick(vl);
                vr = self.shelf[1].tick(vr);
            }
            if use_bell {
                vl = self.bell[0].tick(vl);
                vr = self.bell[1].tick(vr);
            }
            *l = vl;
            *r = vr;
        }
    }
}

/// Per-string isolated synth + dynamic tone-color filter sharing the same `Arc<SoundFont>`.
/// Ensures simultaneous chord notes, cross-string NaturalRing, palm mutes, and harmonics on
/// different strings never overwrite or bleed into each other's timbre filter (P2-1).
pub(super) struct StringSynth {
    pub(super) synth: Synthesizer,
    pub(super) filter: DynamicTimbreFilter,
    channel_cursor: usize,
}

impl StringSynth {
    pub(super) fn new(
        bank: &Arc<SoundFont>,
        bank_number: i32,
        patch_number: i32,
        enable_synth_fx: bool,
        init_phase: usize,
    ) -> Result<Self, String> {
        let mut settings = SynthesizerSettings::new(SAMPLE_RATE as i32);
        settings.enable_reverb_and_chorus = enable_synth_fx;
        let mut synth = Synthesizer::new(bank, &settings).map_err(|error| error.to_string())?;
        for channel in MELODY_CHANNELS {
            synth.process_midi_message(channel, 0xB0, 0, bank_number);
            synth.process_midi_message(channel, 0xC0, patch_number, 0);
            synth.process_midi_message(channel, 0xB0, 11, 127);
            synth.process_midi_message(channel, 0xB0, 10, 64);
            for (controller, value) in [(101, 0), (100, 0), (6, BEND_RANGE), (38, 0)] {
                synth.process_midi_message(channel, 0xB0, controller, value);
            }
        }
        if init_phase > 0 {
            let mut scratch_l = [0.0_f32; 256];
            let mut scratch_r = [0.0_f32; 256];
            let mut rem = init_phase;
            while rem > 0 {
                let n = rem.min(scratch_l.len());
                synth.render(&mut scratch_l[..n], &mut scratch_r[..n]);
                rem -= n;
            }
        }
        Ok(Self {
            synth,
            filter: DynamicTimbreFilter::new(),
            channel_cursor: 0,
        })
    }

    pub(super) fn next_channel(&mut self, active: Option<StringVoice>) -> i32 {
        for _ in 0..MELODY_CHANNELS.len() {
            let ch = MELODY_CHANNELS[self.channel_cursor];
            self.channel_cursor = (self.channel_cursor + 1) % MELODY_CHANNELS.len();
            if active.is_none_or(|v| v.channel != ch) {
                return ch;
            }
        }
        MELODY_CHANNELS[0]
    }
}
