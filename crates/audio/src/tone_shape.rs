use crate::GuitarTone;
use std::sync::atomic::{AtomicBool, Ordering};
static STUDIO: AtomicBool = AtomicBool::new(true);

pub fn set_studio_tone(enabled: bool) {
    STUDIO.store(enabled, Ordering::Relaxed);
}
pub fn studio_tone() -> bool {
    STUDIO.load(Ordering::Relaxed)
}

#[derive(Clone, Copy, Default)]
struct Biquad {
    b: [f32; 3],
    a: [f32; 2],
    z: [f32; 2],
}

impl Biquad {
    fn new(rate: u32, hz: f32, q: f32, gain: f32, kind: u8) -> Self {
        let (s, c) = (std::f32::consts::TAU * hz / rate as f32).sin_cos();
        let k = s / (2.0 * q);
        let g = 10.0_f32.powf(gain / 40.0);
        let (b, a0, a2) = match kind {
            0 => ([(1.0 - c) / 2.0, 1.0 - c, (1.0 - c) / 2.0], 1.0 + k, 1.0 - k),
            1 => ([(1.0 + c) / 2.0, -1.0 - c, (1.0 + c) / 2.0], 1.0 + k, 1.0 - k),
            _ => ([1.0 + k * g, -2.0 * c, 1.0 - k * g], 1.0 + k / g, 1.0 - k / g),
        };
        Self { b: b.map(|x| x / a0), a: [-2.0 * c / a0, a2 / a0], z: [0.0; 2] }
    }

    fn tick(&mut self, sample: f32) -> f32 {
        let output = sample * self.b[0] + self.z[0];
        self.z[0] = sample * self.b[1] - self.a[0] * output + self.z[1];
        self.z[1] = sample * self.b[2] - self.a[1] * output;
        output
    }
}

struct LegacyReflection {
    taps: [usize; 2],
    buffer: Vec<[f32; 2]>,
    write: usize,
    previous: [f32; 2],
    wet: f32,
}

impl LegacyReflection {
    fn new(rate: u32, left_ms: f32, right_ms: f32, wet: f32) -> Self {
        let taps = [left_ms, right_ms].map(|ms| (rate as f32 * ms / 1000.0).round().max(1.0) as usize);
        let len = taps[0].max(taps[1]) + 1;
        Self {
            taps,
            buffer: vec![[0.0; 2]; len],
            write: 0,
            previous: [0.0; 2],
            wet,
        }
    }

    fn reset(&mut self) {
        self.buffer.fill([0.0; 2]);
        self.write = 0;
        self.previous = [0.0; 2];
    }

    fn process_interleaved(&mut self, samples: &mut [f32]) {
        let len = self.buffer.len();
        for frame in samples.as_chunks_mut::<2>().0.iter_mut() {
            let w = self.write;
            let old = [
                self.buffer[(w + len - self.taps[0]) % len][1],
                self.buffer[(w + len - self.taps[1]) % len][0],
            ];
            for channel in 0..2 {
                self.previous[channel] += 0.42 * (old[channel] - self.previous[channel]);
                self.buffer[w][channel] = frame[channel] + 0.26 * self.previous[channel];
                frame[channel] += self.wet * self.previous[channel];
            }
            self.write = (w + 1) % len;
        }
    }
}

/// Persistent, streaming classic guitar shaper (filters + reflection delay lines allocated once)
/// so chunked 256-frame live preview matches full-track offline rendering bit-for-bit with
/// zero heap allocations or deallocations on the audio thread (P2-1).
pub(crate) struct LegacyToneShaper {
    tone: GuitarTone,
    custom: bool,
    stages_on: [[Biquad; 5]; 2],
    stages_on_len: usize,
    stages_off: [[Biquad; 5]; 2],
    stages_off_len: usize,
    reflections: [Option<LegacyReflection>; 2],
}

impl LegacyToneShaper {
    pub(crate) fn new(rate: u32, tone: GuitarTone, custom: bool) -> Self {
        let build_stages = |specs: &[(f32, f32, f32, u8)]| -> ([[Biquad; 5]; 2], usize) {
            let mut ch = [Biquad::default(); 5];
            for (i, &(hz, q, g, k)) in specs.iter().take(5).enumerate() {
                ch[i] = Biquad::new(rate, hz, q, g, k);
            }
            ([ch, ch], specs.len().min(5))
        };

        let on_specs: &[(f32, f32, f32, u8)] = match tone {
            GuitarTone::Steel => &[(68.0, 0.707, 0.0, 1), (118.0, 1.1, 2.6, 2), (340.0, 1.3, -1.8, 2), (4200.0, 0.8, 2.3, 2)],
            GuitarTone::Nylon => &[(64.0, 0.707, 0.0, 1), (145.0, 1.1, 2.2, 2), (2650.0, 1.2, 1.3, 2), (9200.0, 0.707, 0.0, 0)],
            GuitarTone::Electric => &[(76.0, 0.707, 0.0, 1), (480.0, 1.1, -2.6, 2), (2750.0, 1.25, 2.8, 2), (6900.0, 0.72, 0.0, 0)],
            GuitarTone::Overdrive if custom => &[(5200.0, 0.75, 0.0, 0)],
            GuitarTone::Overdrive => &[(118.0, 0.75, 0.0, 1), (820.0, 1.15, 5.2, 2), (138.0, 1.35, 2.4, 2), (2350.0, 1.3, 2.2, 2), (4800.0, 0.75, 0.0, 0)],
        };
        let off_specs: &[(f32, f32, f32, u8)] = match tone {
            GuitarTone::Overdrive => &[(5200.0, 0.75, 0.0, 0)],
            _ => &[],
        };
        let (stages_on, stages_on_len) = build_stages(on_specs);
        let (stages_off, stages_off_len) = build_stages(off_specs);

        let reflections = match tone {
            GuitarTone::Steel => [Some(LegacyReflection::new(rate, 11.4, 16.9, 0.14)), None],
            GuitarTone::Nylon => [Some(LegacyReflection::new(rate, 15.2, 22.8, 0.18)), None],
            GuitarTone::Electric => [
                Some(LegacyReflection::new(rate, 29.7, 43.1, 0.15)),
                Some(LegacyReflection::new(rate, 58.7, 47.8, 0.07)),
            ],
            GuitarTone::Overdrive if !custom => [Some(LegacyReflection::new(rate, 18.0, 23.0, 0.11)), None],
            GuitarTone::Overdrive => [None, None],
        };

        Self {
            tone,
            custom,
            stages_on,
            stages_on_len,
            stages_off,
            stages_off_len,
            reflections,
        }
    }

    pub(crate) fn matches_source(&self, tone: GuitarTone, custom: bool) -> bool {
        self.tone == tone && self.custom == custom
    }

    pub(crate) fn is_custom(&self) -> bool {
        self.custom
    }

    pub(crate) fn reset(&mut self) {
        for ch in 0..2 {
            for s in &mut self.stages_on[ch] { s.z = [0.0; 2]; }
            for s in &mut self.stages_off[ch] { s.z = [0.0; 2]; }
        }
        for refl in self.reflections.iter_mut().flatten() {
            refl.reset();
        }
    }

    pub(crate) fn process_interleaved(&mut self, samples: &mut [f32], enabled: bool) {
        let drive = matches!(self.tone, GuitarTone::Overdrive) && !self.custom;
        if !enabled && !drive {
            return;
        }
        let (channels, len) = if enabled {
            (&mut self.stages_on, self.stages_on_len)
        } else {
            (&mut self.stages_off, self.stages_off_len)
        };
        for frame in samples.as_chunks_mut::<2>().0 {
            for (sample, channel) in frame.iter_mut().zip(channels.iter_mut()) {
                let mut value = if sample.is_finite() { *sample } else { 0.0 };
                for (i, stage) in channel[..len].iter_mut().enumerate() {
                    if drive && (i == 2 || (i == 0 && !enabled)) {
                        value = ((value + 0.08 * value * value) * 3.2).tanh() * 0.89;
                    }
                    value = stage.tick(value);
                }
                *sample = value;
            }
        }
        if enabled {
            for refl in self.reflections.iter_mut().flatten() {
                refl.process_interleaved(samples);
            }
        }
    }
}

pub(crate) fn shape_legacy(samples: &mut [f32], rate: u32, tone: GuitarTone, custom: bool, enabled: bool) {
    let mut shaper = LegacyToneShaper::new(rate, tone, custom);
    shaper.process_interleaved(samples, enabled);
}

#[cfg(test)]
#[test]
fn studio_bypass_and_cabinet_produce_finite_samples() {
    let mut dry = vec![0.0; 6400];
    dry[0] = 0.5;
    let original = dry.clone();
    shape_legacy(&mut dry, 32000, GuitarTone::Electric, false, false);
    assert_eq!(dry, original);
    shape_legacy(&mut dry, 32000, GuitarTone::Electric, false, true);
    assert_ne!(dry, original);
    assert!(dry.iter().all(|sample| sample.is_finite()));

    // P2-1: Streaming 256-frame chunked processing must match full-buffer processing bit-for-bit
    let mut whole = vec![0.0_f32; 9600];
    whole[0] = 0.6;
    whole[1] = 0.6;
    let mut chunked = whole.clone();
    shape_legacy(&mut whole, 48_000, GuitarTone::Electric, false, true);
    let mut streaming = LegacyToneShaper::new(48_000, GuitarTone::Electric, false);
    for chunk in chunked.chunks_mut(512) {
        streaming.process_interleaved(chunk, true);
    }
    let tail_peak = chunked[2800..].iter().fold(0.0_f32, |m, s| m.max(s.abs()));
    assert!(tail_peak > 0.01, "P2-1: classic electric reflection tail lost in chunked mode: {tail_peak}");
    for (a, b) in whole.iter().zip(&chunked) {
        assert!((a - b).abs() < 1e-6, "P2-1: chunked classic shaper diverged from whole buffer");
    }
}
