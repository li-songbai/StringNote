/// Smooth 4-channel Householder Feedback Delay Network (FDN) stereo reverb
/// with pre-delay, input DC blocker, mono-compatible readout, and per-line HF damping.
/// Deterministic from zero state, zero allocations during processing.
pub struct FdnReverb {
    pre_delay: Vec<f32>,
    pre_pos: usize,
    lines: [Vec<f32>; 4],
    pos: [usize; 4],
    damp: [f32; 4],
    diff_buf: [Vec<f32>; 2],
    diff_pos: [usize; 2],
    dc_x: f32,
    dc_y: f32,
    dc_r: f32,
    active: bool,
}

impl FdnReverb {
    pub fn new(rate: u32) -> Self {
        let scale = rate as f32 / 48_000.0;
        let pre_len = ((576.0 * scale).round() as usize).max(16); // ~12 ms pre-delay
        // Mutually prime delay lengths (~29ms, 37ms, 43ms, 53ms at 48kHz)
        let lens = [1399, 1777, 2069, 2543].map(|n| ((n as f32 * scale).round() as usize).max(32));
        let diffs = [211, 307].map(|n| ((n as f32 * scale).round() as usize).max(16));
        let dc_r = (-std::f32::consts::TAU * 22.0 / rate.max(8_000) as f32).exp();
        Self {
            pre_delay: vec![0.0; pre_len],
            pre_pos: 0,
            lines: lens.map(|l| vec![0.0; l]),
            pos: [0; 4],
            damp: [0.0; 4],
            diff_buf: diffs.map(|l| vec![0.0; l]),
            diff_pos: [0; 2],
            dc_x: 0.0,
            dc_y: 0.0,
            dc_r,
            active: false,
        }
    }

    pub fn reset(&mut self) {
        self.clear_tail();
    }

    fn clear_tail(&mut self) {
        self.pre_delay.fill(0.0);
        self.pre_pos = 0;
        for line in &mut self.lines {
            line.fill(0.0);
        }
        self.pos = [0; 4];
        self.damp = [0.0; 4];
        for diff in &mut self.diff_buf {
            diff.fill(0.0);
        }
        self.diff_pos = [0; 2];
        self.dc_x = 0.0;
        self.dc_y = 0.0;
        self.active = false;
    }

    #[inline]
    pub fn process_frame(
        &mut self,
        left: &mut f32,
        right: &mut f32,
        mix: f32,
        room_size: f32,
        damping: f32,
    ) {
        if mix <= 0.003 {
            if self.active {
                self.clear_tail();
            }
            return;
        }
        self.active = true;
        let raw_mono = (*left + *right) * 0.5;
        let mono_in = raw_mono - self.dc_x + self.dc_r * self.dc_y;
        self.dc_x = raw_mono;
        self.dc_y = if mono_in.is_finite() { mono_in } else { 0.0 };

        let pre_out = self.pre_delay[self.pre_pos];
        self.pre_delay[self.pre_pos] = self.dc_y;
        self.pre_pos = (self.pre_pos + 1) % self.pre_delay.len();

        // Two short input allpass diffusers smear attack transients smoothly
        let mut x = pre_out;
        for idx in 0..2 {
            let p = self.diff_pos[idx];
            let d = self.diff_buf[idx][p];
            let v = x - 0.5 * d;
            x = d + 0.5 * v;
            self.diff_buf[idx][p] = v;
            self.diff_pos[idx] = (p + 1) % self.diff_buf[idx].len();
        }

        // Read 4 FDN delay lines
        let damp_k = (1.0 - damping.clamp(0.05, 0.95) * 0.72).clamp(0.18, 0.92);
        let fb = 0.58 + room_size.clamp(0.1, 0.95) * 0.34;
        for i in 0..4 {
            let raw = self.lines[i][self.pos[i]];
            self.damp[i] += damp_k * (raw - self.damp[i]);
        }
        let y = self.damp;

        // Orthogonal 4x4 Householder feedback matrix: H = I - 0.5 * 1 * 1^T.
        // Uniform-sign injection sits in the -1 eigenspace of H (preventing +1 DC blowup),
        // while orthogonal L/R readout keeps mono sum warm and stereo side wide.
        let sum = 0.5 * (y[0] + y[1] + y[2] + y[3]);
        let inject = [x * 0.50, x * 0.48, x * 0.46, x * 0.44];
        for i in 0..4 {
            let next = (y[i] - sum) * fb + inject[i];
            self.lines[i][self.pos[i]] = if next.is_finite() { next } else { 0.0 };
            self.pos[i] = (self.pos[i] + 1) % self.lines[i].len();
        }

        let wet_l = (y[0] + y[1] + y[2] - y[3]) * 0.48;
        let wet_r = (y[0] - y[1] + y[2] + y[3]) * 0.48;
        let dry_g = 1.0 - mix * 0.30;
        *left = *left * dry_g + wet_l * mix;
        *right = *right * dry_g + wet_r * mix;
    }
}
