use super::params::{AmpMode, DelaySubdivision};

#[derive(Clone, Copy, Debug)]
pub enum FilterKind {
    LowPass,
    HighPass,
    Peaking,
    LowShelf,
    HighShelf,
}

#[derive(Clone, Copy, Default)]
pub struct Biquad {
    b: [f32; 3],
    a: [f32; 2],
    z: [f32; 2],
}

impl Biquad {
    pub fn identity() -> Self {
        Self { b: [1.0, 0.0, 0.0], a: [0.0, 0.0], z: [0.0; 2] }
    }

    pub fn reset(&mut self) {
        self.z = [0.0; 2];
    }

    pub fn design(rate: u32, hz: f32, q: f32, gain_db: f32, kind: FilterKind) -> Self {
        let mut filter = Self::identity();
        filter.update(rate, hz, q, gain_db, kind);
        filter
    }

    pub fn update(&mut self, rate: u32, hz: f32, q: f32, gain_db: f32, kind: FilterKind) {
        let rate = rate.max(8_000);
        let nyquist = rate as f32 * 0.48;
        let freq = hz.clamp(16.0, nyquist);
        let q = q.clamp(0.25, 12.0);
        let (s, c) = (std::f32::consts::TAU * freq / rate as f32).sin_cos();
        let alpha = s / (2.0 * q);
        let a_lin = 10.0_f32.powf(gain_db.clamp(-24.0, 24.0) / 40.0);
        let sqrt_a2 = 2.0 * a_lin.sqrt() * alpha;
        let (b0, b1, b2, a0, a1, a2) = match kind {
            FilterKind::LowPass => ((1.0 - c) * 0.5, 1.0 - c, (1.0 - c) * 0.5, 1.0 + alpha, -2.0 * c, 1.0 - alpha),
            FilterKind::HighPass => ((1.0 + c) * 0.5, -(1.0 + c), (1.0 + c) * 0.5, 1.0 + alpha, -2.0 * c, 1.0 - alpha),
            FilterKind::Peaking => (1.0 + alpha * a_lin, -2.0 * c, 1.0 - alpha * a_lin, 1.0 + alpha / a_lin, -2.0 * c, 1.0 - alpha / a_lin),
            FilterKind::LowShelf => (
                a_lin * ((a_lin + 1.0) - (a_lin - 1.0) * c + sqrt_a2),
                2.0 * a_lin * ((a_lin - 1.0) - (a_lin + 1.0) * c),
                a_lin * ((a_lin + 1.0) - (a_lin - 1.0) * c - sqrt_a2),
                (a_lin + 1.0) + (a_lin - 1.0) * c + sqrt_a2,
                -2.0 * ((a_lin - 1.0) + (a_lin + 1.0) * c),
                (a_lin + 1.0) + (a_lin - 1.0) * c - sqrt_a2,
            ),
            FilterKind::HighShelf => (
                a_lin * ((a_lin + 1.0) + (a_lin - 1.0) * c + sqrt_a2),
                -2.0 * a_lin * ((a_lin - 1.0) + (a_lin + 1.0) * c),
                a_lin * ((a_lin + 1.0) + (a_lin - 1.0) * c - sqrt_a2),
                (a_lin + 1.0) - (a_lin - 1.0) * c + sqrt_a2,
                2.0 * ((a_lin - 1.0) - (a_lin + 1.0) * c),
                (a_lin + 1.0) - (a_lin - 1.0) * c - sqrt_a2,
            ),
        };
        if a0.abs() > 1e-12 {
            self.b = [b0 / a0, b1 / a0, b2 / a0];
            self.a = [a1 / a0, a2 / a0];
        }
    }

    #[inline]
    pub fn tick(&mut self, x: f32) -> f32 {
        let y = x * self.b[0] + self.z[0];
        self.z[0] = x * self.b[1] - self.a[0] * y + self.z[1];
        self.z[1] = x * self.b[2] - self.a[1] * y;
        y
    }
}

/// Smooth gentle optical compressor for acoustic & clean guitar sustain clarity.
pub struct OpticalCompressor {
    env: f32,
    attack_coeff: f32,
    release_coeff: f32,
}

impl OpticalCompressor {
    pub fn new(rate: u32) -> Self {
        let r = rate as f32;
        Self {
            env: 0.0,
            attack_coeff: (-1.0 / (r * 0.012)).exp(),
            release_coeff: (-1.0 / (r * 0.140)).exp(),
        }
    }

    pub fn reset(&mut self) {
        self.env = 0.0;
    }

    #[inline]
    pub fn process_frame(&mut self, left: &mut f32, right: &mut f32, amount: f32) {
        if amount <= 0.005 {
            self.env = 0.0;
            return;
        }
        let detector = left.abs().max(right.abs());
        let coeff = if detector > self.env { self.attack_coeff } else { self.release_coeff };
        self.env = coeff * self.env + (1.0 - coeff) * detector;
        let threshold = 0.28 - amount * 0.14;
        let ratio = 1.0 + amount * 3.0;
        let gain = if self.env > threshold {
            let over = self.env / threshold.max(1e-4);
            over.powf((1.0 / ratio) - 1.0)
        } else {
            1.0
        };
        let makeup = 1.0 + amount * 0.32;
        let final_gain = gain * makeup;
        *left *= final_gain;
        *right *= final_gain;
    }
}

/// 2x oversampled dual-stage asymmetric tube overdrive with anti-aliasing & DC blocking.
pub struct TubeOverdrive2x {
    pre_hpf: [Biquad; 2],
    pre_mid: [Biquad; 2],
    up_lpf: [Biquad; 2],
    down_lpf: [Biquad; 2],
    tone_lpf: [Biquad; 2],
    dc_x: [f32; 2],
    dc_y: [f32; 2],
    rate: u32,
}

impl TubeOverdrive2x {
    pub fn new(rate: u32) -> Self {
        let over_rate = rate * 2;
        let pre_hpf = Biquad::design(rate, 115.0, 0.72, 0.0, FilterKind::HighPass);
        let pre_mid = Biquad::design(rate, 760.0, 1.05, 3.8, FilterKind::Peaking);
        let up = Biquad::design(over_rate, rate as f32 * 0.42, 0.707, 0.0, FilterKind::LowPass);
        let down = Biquad::design(over_rate, rate as f32 * 0.42, 0.707, 0.0, FilterKind::LowPass);
        let tone = Biquad::design(rate, 5400.0, 0.72, 0.0, FilterKind::LowPass);
        Self {
            pre_hpf: [pre_hpf, pre_hpf],
            pre_mid: [pre_mid, pre_mid],
            up_lpf: [up, up],
            down_lpf: [down, down],
            tone_lpf: [tone, tone],
            dc_x: [0.0; 2],
            dc_y: [0.0; 2],
            rate,
        }
    }

    pub fn reset(&mut self) {
        for ch in 0..2 {
            self.pre_hpf[ch].reset();
            self.pre_mid[ch].reset();
            self.up_lpf[ch].reset();
            self.down_lpf[ch].reset();
            self.tone_lpf[ch].reset();
        }
        self.dc_x = [0.0; 2];
        self.dc_y = [0.0; 2];
    }

    pub fn update_tone(&mut self, mode: AmpMode, tone: f32) {
        let cutoff = 2600.0 + tone.clamp(0.0, 1.0) * 5800.0;
        let pre_boost = match mode {
            AmpMode::Lead => 5.4,
            AmpMode::Crunch => 4.0,
            AmpMode::Edge => 2.4,
            _ => 0.8,
        };
        let hpf = match mode {
            AmpMode::Lead => 145.0,
            AmpMode::Crunch => 122.0,
            AmpMode::Edge => 96.0,
            _ => 72.0,
        };
        for ch in 0..2 {
            self.pre_hpf[ch].update(self.rate, hpf, 0.72, 0.0, FilterKind::HighPass);
            self.pre_mid[ch].update(self.rate, 760.0, 1.05, pre_boost, FilterKind::Peaking);
            self.tone_lpf[ch].update(self.rate, cutoff, 0.72, 0.0, FilterKind::LowPass);
        }
    }

    #[inline]
    fn shape_stage(x: f32, drive: f32, asym: f32) -> f32 {
        let xd = x * drive;
        let s1 = (xd + asym * (xd * xd).min(4.0)).tanh();
        let bias = -asym * 0.15;
        let zero_bias = bias.tanh();
        (s1 * (1.0 + drive * 0.18) + bias).tanh() - zero_bias
    }

    #[inline]
    pub fn process_frame(&mut self, left: &mut f32, right: &mut f32, mode: AmpMode, gain: f32) {
        if matches!(mode, AmpMode::Off | AmpMode::Nam) {
            return;
        }
        let g = gain.clamp(0.0, 1.0);
        let (drive, asym, makeup) = match mode {
            AmpMode::Clean => (1.15 + g * 1.1, 0.04, 0.92),
            AmpMode::Edge => (1.8 + g * 3.6, 0.11, 0.78),
            AmpMode::Crunch => (3.0 + g * 6.5, 0.14, 0.68),
            AmpMode::Lead => (5.0 + g * 11.0, 0.16, 0.60),
            AmpMode::Off | AmpMode::Nam => return,
        };
        let samples = [left, right];
        for (ch, slot) in samples.into_iter().enumerate() {
            let mut x = *slot;
            if !matches!(mode, AmpMode::Clean) {
                x = self.pre_mid[ch].tick(self.pre_hpf[ch].tick(x));
            }
            // 2x zero-stuffed upsample + anti-imaging filter
            let u0 = self.up_lpf[ch].tick(x * 2.0);
            let u1 = self.up_lpf[ch].tick(0.0);
            let w0 = Self::shape_stage(u0, drive, asym);
            let w1 = Self::shape_stage(u1, drive, asym);
            // Anti-aliasing decimation filter
            let _ = self.down_lpf[ch].tick(w0);
            let dec = self.down_lpf[ch].tick(w1);
            // DC blocker removes asymmetry offset
            let y = dec - self.dc_x[ch] + 0.996 * self.dc_y[ch];
            self.dc_x[ch] = dec;
            self.dc_y[ch] = y;
            *slot = self.tone_lpf[ch].tick(y * makeup);
        }
    }
}

/// Subtle lush stereo chorus for clean/ambient guitar tones.
/// Uses an absolute timeline frame index so windowed and full renders stay phase-locked.
pub struct StereoChorus {
    buf: Vec<[f32; 2]>,
    write: usize,
    frame_index: u64,
    rate: f32,
}

impl StereoChorus {
    pub fn new(rate: u32) -> Self {
        let len = (rate as usize * 35 / 1000).max(64);
        Self { buf: vec![[0.0; 2]; len], write: 0, frame_index: 0, rate: rate as f32 }
    }

    pub fn reset(&mut self) {
        self.buf.fill([0.0, 0.0]);
        self.write = 0;
    }

    pub fn set_start_frame(&mut self, start_frame: usize) {
        self.frame_index = start_frame as u64;
    }

    #[inline]
    pub fn process_frame(&mut self, left: &mut f32, right: &mut f32, mix: f32) {
        let len = self.buf.len();
        self.buf[self.write] = [*left, *right];
        let phase = ((self.frame_index as f64 * 0.72) / f64::from(self.rate)).fract() as f32;
        self.frame_index = self.frame_index.wrapping_add(1);
        if mix <= 0.004 {
            self.write = (self.write + 1) % len;
            return;
        }
        let base_delay = self.rate * 0.011;
        let depth = self.rate * 0.0032;
        let lfo_l = (phase * std::f32::consts::TAU).sin();
        let lfo_r = ((phase + 0.25) * std::f32::consts::TAU).sin();
        let wet_l = self.read_interp(0, base_delay + depth * lfo_l);
        let wet_r = self.read_interp(1, base_delay + depth * lfo_r);
        *left = *left * (1.0 - mix * 0.35) + wet_l * mix * 0.65;
        *right = *right * (1.0 - mix * 0.35) + wet_r * mix * 0.65;
        self.write = (self.write + 1) % len;
    }

    #[inline]
    fn read_interp(&self, ch: usize, delay: f32) -> f32 {
        let len = self.buf.len();
        let d = delay.clamp(1.0, (len - 2) as f32);
        let i0 = (self.write + len - d.floor() as usize) % len;
        let i1 = (i0 + len - 1) % len;
        let frac = d.fract();
        self.buf[i0][ch] * (1.0 - frac) + self.buf[i1][ch] * frac
    }
}

/// Damped ping-pong tempo-synced stereo delay (2.6 s buffer covering 24–360 BPM).
pub struct TempoDelay {
    buf: Vec<[f32; 2]>,
    write: usize,
    lp: [f32; 2],
    rate: u32,
    active: bool,
}

impl TempoDelay {
    pub fn new(rate: u32) -> Self {
        let max_len = (rate as usize * 2600 / 1000).max(1024);
        Self { buf: vec![[0.0; 2]; max_len], write: 0, lp: [0.0; 2], rate, active: false }
    }

    pub fn reset(&mut self) {
        self.buf.fill([0.0, 0.0]);
        self.write = 0;
        self.lp = [0.0; 2];
        self.active = false;
    }

    #[inline]
    pub fn process_frame(
        &mut self,
        left: &mut f32,
        right: &mut f32,
        mix: f32,
        bpm: f32,
        subdivision: DelaySubdivision,
    ) {
        let len = self.buf.len();
        if mix <= 0.004 {
            if self.active {
                self.reset();
            }
            return;
        }
        self.active = true;
        let beat_sec = 60.0 / bpm.clamp(24.0, 360.0);
        let mult = match subdivision {
            DelaySubdivision::Quarter => 1.0,
            DelaySubdivision::Eighth => 0.5,
            DelaySubdivision::Dotted8 => 0.75,
            DelaySubdivision::Triplet => 1.0 / 3.0,
        };
        let tap_l = ((beat_sec * mult * self.rate as f32).round() as usize).clamp(32, len - 1);
        let tap_r = ((tap_l as f32 * 0.96).round() as usize).clamp(32, len - 1);
        let dl = self.buf[(self.write + len - tap_l) % len][0];
        let dr = self.buf[(self.write + len - tap_r) % len][1];
        self.lp[0] += 0.35 * (dl - self.lp[0]);
        self.lp[1] += 0.35 * (dr - self.lp[1]);
        let feedback = 0.34;
        self.buf[self.write][0] = *left + self.lp[1] * feedback;
        self.buf[self.write][1] = *right + self.lp[0] * feedback;
        *left += self.lp[0] * mix;
        *right += self.lp[1] * mix;
        self.write = (self.write + 1) % len;
    }
}

/// Phase-gentle micro stereo widener replacing harsh comb-filter reflections.
pub struct StereoWidener {
    ap_buf: Vec<f32>,
    write: usize,
    active: bool,
}

impl StereoWidener {
    pub fn new(rate: u32) -> Self {
        let len = (rate as usize * 12 / 1000).max(16);
        Self { ap_buf: vec![0.0; len], write: 0, active: false }
    }

    pub fn reset(&mut self) {
        self.ap_buf.fill(0.0);
        self.write = 0;
        self.active = false;
    }

    #[inline]
    pub fn process_frame(&mut self, left: &mut f32, right: &mut f32, width: f32) {
        if width <= 0.005 {
            if self.active {
                self.reset();
            }
            return;
        }
        self.active = true;
        let mid = (*left + *right) * 0.5;
        let orig_side = (*left - *right) * 0.5;
        let len = self.ap_buf.len();
        let delayed = self.ap_buf[self.write];
        // First-order allpass decorrelation creates width without comb notches in mono sum
        let g = 0.45;
        let allpass_in = mid - g * delayed;
        let decorr = delayed + g * allpass_in;
        self.ap_buf[self.write] = allpass_in;
        self.write = (self.write + 1) % len;
        let side = orig_side * (1.0 + width * 0.55) + (decorr - mid) * width * 0.22;
        *left = mid + side;
        *right = mid - side;
    }
}
