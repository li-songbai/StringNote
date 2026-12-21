use crate::GuitarTone;
use std::sync::atomic::{AtomicBool, Ordering};
static STUDIO: AtomicBool = AtomicBool::new(true);

pub fn set_studio_tone(enabled: bool) { STUDIO.store(enabled, Ordering::Relaxed); }
pub fn studio_tone() -> bool { STUDIO.load(Ordering::Relaxed) }

#[derive(Clone, Copy, Default)]
struct Biquad { b: [f32; 3], a: [f32; 2], z: [f32; 2] }
impl Biquad {
    fn new(rate: u32, hz: f32, q: f32, gain: f32, kind: u8) -> Self {
        let (s, c) = (std::f32::consts::TAU * hz / rate as f32).sin_cos();
        let k = s / (2.0 * q);
        let g = 10.0_f32.powf(gain / 40.0);
        let (b, a0, a2) = match kind {
            0 => ([(1.0-c)/2.0, 1.0-c, (1.0-c)/2.0], 1.0+k, 1.0-k),
            1 => ([(1.0+c)/2.0, -1.0-c, (1.0+c)/2.0], 1.0+k, 1.0-k),
            _ => ([1.0+k*g, -2.0*c, 1.0-k*g], 1.0+k/g, 1.0-k/g),
        };
        Self { b: b.map(|x| x/a0), a: [-2.0*c/a0, a2/a0], z: [0.0; 2] }
    }
    fn tick(&mut self, sample: f32) -> f32 {
        let output = sample*self.b[0] + self.z[0];
        self.z[0] = sample*self.b[1] - self.a[0]*output + self.z[1];
        self.z[1] = sample*self.b[2] - self.a[1]*output;
        output
    }
}

fn reflection(samples: &mut [f32], rate: u32, left_ms: f32, right_ms: f32, wet: f32) {
    let taps = [left_ms, right_ms].map(|ms| (rate as f32 * ms/1000.0).round().max(1.0) as usize);
    let mut buffer = vec![[0.0f32;2]; taps[0].max(taps[1]) + 1];
    let len = buffer.len();
    let mut previous = [0.0;2];
    for (i, frame) in samples.as_chunks_mut::<2>().0.iter_mut().enumerate() {
        let w = i%len;
        let old = [buffer[(w+len-taps[0])%len][1], buffer[(w+len-taps[1])%len][0]];
        for channel in 0..2 {
            previous[channel] += 0.42*(old[channel]-previous[channel]);
            buffer[w][channel] = frame[channel] + 0.26*previous[channel];
            frame[channel] += wet*previous[channel];
        }
    }
}

pub(super) fn shape(samples: &mut [f32], rate: u32, tone: GuitarTone, custom: bool, enabled: bool) {
    let drive = matches!(tone, GuitarTone::Overdrive) && !custom;
    if !enabled && !drive { return; }
    let filters: &[(f32, f32, f32, u8)] = match tone {
        GuitarTone::Steel => &[(68.0,0.707,0.0,1),(118.0,1.1,2.6,2),(340.0,1.3,-1.8,2),(4200.0,0.8,2.3,2)],
        GuitarTone::Nylon => &[(64.0,0.707,0.0,1),(145.0,1.1,2.2,2),(2650.0,1.2,1.3,2),(9200.0,0.707,0.0,0)],
        GuitarTone::Electric => &[(76.0,0.707,0.0,1),(480.0,1.1,-2.6,2),(2750.0,1.25,2.8,2),(6900.0,0.72,0.0,0)],
        GuitarTone::Overdrive if custom || !enabled => &[(5200.0,0.75,0.0,0)],
        GuitarTone::Overdrive => &[(118.0,0.75,0.0,1),(820.0,1.15,5.2,2),(138.0,1.35,2.4,2),(2350.0,1.3,2.2,2),(4800.0,0.75,0.0,0)],
    };
    let stages: Vec<_> = filters.iter().map(|&(hz,q,g,k)| Biquad::new(rate,hz,q,g,k)).collect();
    let mut channels = [stages.clone(), stages];
    for frame in samples.as_chunks_mut::<2>().0 {
        for (sample, channel) in frame.iter_mut().zip(channels.iter_mut()) {
            let mut value = if sample.is_finite() { *sample } else { 0.0 };
            for (i, stage) in channel.iter_mut().enumerate() {
                if drive && (i == 2 || (i == 0 && !enabled)) {
                    value = ((value + 0.08 * value * value) * 3.2).tanh() * 0.89;
                }
                value = stage.tick(value);
            }
            *sample = value;
        }
    }
    if enabled { match tone {
        GuitarTone::Steel => reflection(samples, rate, 11.4, 16.9, 0.14),
        GuitarTone::Nylon => reflection(samples, rate, 15.2, 22.8, 0.18),
        GuitarTone::Electric => {
            reflection(samples, rate, 29.7, 43.1, 0.15);
            reflection(samples, rate, 58.7, 47.8, 0.07);
        }
        GuitarTone::Overdrive if !custom => reflection(samples, rate, 18.0, 23.0, 0.11),
        GuitarTone::Overdrive => (),
    } }
}

#[cfg(test)]
#[test]
fn studio_bypass_and_cabinet_produce_finite_samples() {
    let mut dry = vec![0.0; 6400]; dry[0] = 0.5;
    let original = dry.clone();
    shape(&mut dry, 32000, GuitarTone::Electric, false, false);
    assert_eq!(dry, original);
    shape(&mut dry, 32000, GuitarTone::Electric, false, true);
    assert_ne!(dry, original);
    assert!(dry.iter().all(|sample| sample.is_finite()));
}
