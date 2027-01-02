use super::filters::{Biquad, FilterKind};
use fft_convolver::FFTConvolver;
use std::sync::{Arc, OnceLock};

pub const MAX_IR_BYTES: usize = 2 * 1024 * 1024;
pub const MAX_IR_SECONDS: f32 = 0.200;
const IR_BLOCK_SIZE: usize = 256;
const TARGET_RATE: u32 = 48_000;

#[derive(Clone, Debug)]
pub struct ImpulseResponse {
    pub left: Vec<f32>,
    pub right: Vec<f32>,
    pub sample_rate: u32,
}

impl ImpulseResponse {
    pub fn duration_ms(&self) -> f32 {
        self.left.len() as f32 * 1000.0 / self.sample_rate.max(1) as f32
    }
}

/// Normalizes an IR to unity L2 energy so switching cabinets/bodies does not jump loudness.
fn normalize_ir(mut left: Vec<f32>, mut right: Vec<f32>, sample_rate: u32) -> Result<Arc<ImpulseResponse>, String> {
    if left.is_empty() || left.len() != right.len() {
        return Err("IR 文件不包含有效脉冲响应数据。".into());
    }
    let energy: f64 = left
        .iter()
        .zip(&right)
        .map(|(&l, &r)| f64::from(l) * f64::from(l) + f64::from(r) * f64::from(r))
        .sum();
    let norm = (energy * 0.5).sqrt();
    if !norm.is_finite() || norm < 1e-6 {
        return Err("IR 文件几乎无声，请换一个有效的箱体或琴体 IR。".into());
    }
    let scale = (1.0 / norm) as f32;
    for sample in left.iter_mut().chain(right.iter_mut()) {
        *sample = if sample.is_finite() { *sample * scale } else { 0.0 };
    }
    Ok(Arc::new(ImpulseResponse { left, right, sample_rate }))
}

fn resample_linear(input: &[f32], src_rate: u32, dst_rate: u32) -> Vec<f32> {
    if src_rate == dst_rate || input.len() < 2 {
        return input.to_vec();
    }
    let ratio = f64::from(src_rate) / f64::from(dst_rate);
    let out_len = ((input.len() as f64) / ratio).round().max(1.0) as usize;
    let mut out = Vec::with_capacity(out_len);
    for i in 0..out_len {
        let pos = i as f64 * ratio;
        let idx = (pos.floor() as usize).min(input.len() - 1);
        let next = (idx + 1).min(input.len() - 1);
        let frac = (pos - idx as f64) as f32;
        out.push(input[idx] * (1.0 - frac) + input[next] * frac);
    }
    out
}

/// Parses an external .wav Impulse Response (16/24/32-bit PCM or 32-bit IEEE float, 1–2 ch, <=200ms).
pub fn parse_wav_ir(bytes: &[u8]) -> Result<Arc<ImpulseResponse>, String> {
    if bytes.len() < 44 || bytes.len() > MAX_IR_BYTES {
        return Err("请选择 2 MiB 以内的有效 .wav IR 文件。".into());
    }
    if bytes.get(..4) != Some(b"RIFF") || bytes.get(8..12) != Some(b"WAVE") {
        return Err("IR 文件必须是标准 RIFF WAVE (.wav) 格式。".into());
    }
    let mut fmt_tag = 0u16;
    let mut channels = 0u16;
    let mut sample_rate = 0u32;
    let mut bits_per_sample = 0u16;
    let mut data_slice: Option<&[u8]> = None;

    let mut pos = 12usize;
    while pos + 8 <= bytes.len() {
        let id = &bytes[pos..pos + 4];
        let size = u32::from_le_bytes(bytes[pos + 4..pos + 8].try_into().unwrap()) as usize;
        let start = pos + 8;
        let end = start.saturating_add(size).min(bytes.len());
        if id == b"fmt " && end - start >= 16 {
            fmt_tag = u16::from_le_bytes(bytes[start..start + 2].try_into().unwrap());
            channels = u16::from_le_bytes(bytes[start + 2..start + 4].try_into().unwrap());
            sample_rate = u32::from_le_bytes(bytes[start + 4..start + 8].try_into().unwrap());
            bits_per_sample = u16::from_le_bytes(bytes[start + 14..start + 16].try_into().unwrap());
            if fmt_tag == 0xFFFE && end - start >= 26 {
                fmt_tag = u16::from_le_bytes(bytes[start + 24..start + 26].try_into().unwrap());
            }
        } else if id == b"data" {
            data_slice = Some(&bytes[start..end]);
        }
        pos = end.saturating_add(size & 1);
    }

    let data = data_slice.ok_or("IR WAV 缺少音频数据块。")?;
    if !matches!(channels, 1 | 2) {
        return Err("IR 文件仅支持单声道或立体声。".into());
    }
    if !(8_000..=192_000).contains(&sample_rate) {
        return Err("IR 文件采样率不在支持范围内（8–192 kHz）。".into());
    }
    let bytes_per_sample = usize::from(bits_per_sample / 8);
    if !matches!((fmt_tag, bits_per_sample), (1, 16) | (1, 24) | (1, 32) | (3, 32)) {
        return Err("IR 文件仅支持 16/24/32-bit PCM 或 32-bit Float WAV。".into());
    }
    let frame_bytes = bytes_per_sample * usize::from(channels);
    let frames = data.len() / frame_bytes;
    let duration = frames as f32 / sample_rate as f32;
    if frames < 8 || duration > MAX_IR_SECONDS + 0.005 {
        return Err("IR 时长须在 200 ms 以内（普通歌曲音频不能当作箱体 IR 导入）。".into());
    }

    let mut left = Vec::with_capacity(frames);
    let mut right = Vec::with_capacity(frames);
    for frame in data.chunks_exact(frame_bytes) {
        let decode = |chunk: &[u8]| -> f32 {
            match (fmt_tag, bits_per_sample) {
                (1, 16) => f32::from(i16::from_le_bytes([chunk[0], chunk[1]])) / 32768.0,
                (1, 24) => {
                    let sign = if chunk[2] & 0x80 != 0 { 0xFF } else { 0x00 };
                    i32::from_le_bytes([chunk[0], chunk[1], chunk[2], sign]) as f32 / 8_388_608.0
                }
                (1, 32) => i32::from_le_bytes([chunk[0], chunk[1], chunk[2], chunk[3]]) as f32 / 2_147_483_648.0,
                (3, 32) => f32::from_le_bytes([chunk[0], chunk[1], chunk[2], chunk[3]]),
                _ => 0.0,
            }
        };
        let l = decode(&frame[..bytes_per_sample]);
        let r = if channels == 2 { decode(&frame[bytes_per_sample..]) } else { l };
        left.push(l);
        right.push(r);
    }

    let max_frames = (TARGET_RATE as f32 * MAX_IR_SECONDS).round() as usize;
    let mut left = resample_linear(&left, sample_rate, TARGET_RATE);
    let mut right = resample_linear(&right, sample_rate, TARGET_RATE);
    left.truncate(max_frames);
    right.truncate(max_frames);
    normalize_ir(left, right, TARGET_RATE)
}

/// Synthesizes minimum-phase physically inspired guitar cabinet / wooden body impulse responses.
fn synthesize_modeled_ir(stages: &[(f32, f32, f32, FilterKind)], early_reflections: &[(usize, f32, f32)]) -> Arc<ImpulseResponse> {
    const LEN: usize = 2048;
    let mut impulse_l = vec![0.0_f32; LEN];
    let mut impulse_r = vec![0.0_f32; LEN];
    impulse_l[0] = 1.0;
    impulse_r[0] = 1.0;
    for &(delay, gl, gr) in early_reflections {
        if delay < LEN {
            impulse_l[delay] += gl;
            impulse_r[delay] += gr;
        }
    }
    let mut fl: Vec<_> = stages
        .iter()
        .map(|&(hz, q, g, kind)| Biquad::design(TARGET_RATE, hz, q, g, kind))
        .collect();
    let mut fr = fl.clone();
    for i in 0..LEN {
        let mut xl = impulse_l[i];
        let mut xr = impulse_r[i];
        for f in &mut fl { xl = f.tick(xl); }
        for f in &mut fr { xr = f.tick(xr); }
        // Smooth window fade on final 128 samples prevents truncation ringing
        let win = if i >= LEN - 128 {
            0.5 * (1.0 + (std::f32::consts::PI * (i - (LEN - 128)) as f32 / 128.0).cos())
        } else {
            1.0
        };
        impulse_l[i] = xl * win;
        impulse_r[i] = xr * win;
    }
    normalize_ir(impulse_l, impulse_r, TARGET_RATE).expect("builtin modeled IR must be valid")
}

pub fn builtin_ir(asset_id: &str) -> Option<Arc<ImpulseResponse>> {
    static DREADNOUGHT: OnceLock<Arc<ImpulseResponse>> = OnceLock::new();
    static OM: OnceLock<Arc<ImpulseResponse>> = OnceLock::new();
    static US_1X12: OnceLock<Arc<ImpulseResponse>> = OnceLock::new();
    static UK_4X12: OnceLock<Arc<ImpulseResponse>> = OnceLock::new();

    match asset_id {
        "builtin:ir-dreadnought" => Some(Arc::clone(DREADNOUGHT.get_or_init(|| {
            synthesize_modeled_ir(
                &[
                    (78.0, 0.72, 0.0, FilterKind::HighPass),
                    (104.0, 2.2, 4.2, FilterKind::Peaking),
                    (205.0, 2.5, 3.0, FilterKind::Peaking),
                    (460.0, 1.4, -2.2, FilterKind::Peaking),
                    (2800.0, 1.1, 1.6, FilterKind::Peaking),
                    (10500.0, 0.72, 0.0, FilterKind::LowPass),
                ],
                &[(68, 0.14, 0.10), (139, -0.09, 0.11), (263, 0.06, -0.07)],
            )
        }))),
        "builtin:ir-om" => Some(Arc::clone(OM.get_or_init(|| {
            synthesize_modeled_ir(
                &[
                    (88.0, 0.72, 0.0, FilterKind::HighPass),
                    (122.0, 2.1, 2.6, FilterKind::Peaking),
                    (245.0, 2.2, 2.2, FilterKind::Peaking),
                    (520.0, 1.5, -2.4, FilterKind::Peaking),
                    (3600.0, 1.0, 2.8, FilterKind::Peaking),
                    (12000.0, 0.72, 0.0, FilterKind::LowPass),
                ],
                &[(54, 0.12, 0.09), (118, -0.08, 0.10), (221, 0.05, -0.05)],
            )
        }))),
        "builtin:ir-us-1x12" => Some(Arc::clone(US_1X12.get_or_init(|| {
            synthesize_modeled_ir(
                &[
                    (86.0, 0.85, 0.0, FilterKind::HighPass),
                    (118.0, 1.8, 3.4, FilterKind::Peaking),
                    (440.0, 1.3, -3.2, FilterKind::Peaking),
                    (2350.0, 1.3, 3.2, FilterKind::Peaking),
                    (5200.0, 0.82, 0.0, FilterKind::LowPass),
                    (5600.0, 0.72, 0.0, FilterKind::LowPass),
                ],
                &[(37, 0.16, 0.12), (91, -0.10, 0.08)],
            )
        }))),
        "builtin:ir-uk-4x12" => Some(Arc::clone(UK_4X12.get_or_init(|| {
            synthesize_modeled_ir(
                &[
                    (96.0, 0.92, 0.0, FilterKind::HighPass),
                    (128.0, 2.1, 4.0, FilterKind::Peaking),
                    (490.0, 1.5, -4.0, FilterKind::Peaking),
                    (2650.0, 1.4, 4.5, FilterKind::Peaking),
                    (4500.0, 0.88, 0.0, FilterKind::LowPass),
                    (4900.0, 0.75, 0.0, FilterKind::LowPass),
                ],
                &[(29, 0.18, 0.14), (73, -0.12, 0.10), (149, 0.07, -0.06)],
            )
        }))),
        _ => None,
    }
}

pub struct StereoIrConvolver {
    left: FFTConvolver<f32>,
    right: FFTConvolver<f32>,
    in_l: Vec<f32>,
    in_r: Vec<f32>,
    out_l: Vec<f32>,
    out_r: Vec<f32>,
    active: bool,
}

impl StereoIrConvolver {
    pub fn new(ir: Option<&ImpulseResponse>) -> Self {
        let mut conv_l = FFTConvolver::default();
        let mut conv_r = FFTConvolver::default();
        let active = if let Some(ir) = ir {
            conv_l.init(IR_BLOCK_SIZE, &ir.left).is_ok()
                && conv_r.init(IR_BLOCK_SIZE, &ir.right).is_ok()
        } else {
            false
        };
        Self {
            left: conv_l,
            right: conv_r,
            in_l: Vec::with_capacity(IR_BLOCK_SIZE),
            in_r: Vec::with_capacity(IR_BLOCK_SIZE),
            out_l: Vec::with_capacity(IR_BLOCK_SIZE),
            out_r: Vec::with_capacity(IR_BLOCK_SIZE),
            active,
        }
    }

    pub fn is_active(&self) -> bool {
        self.active
    }

    pub fn reset(&mut self) {
        if self.active {
            // Flush overlap-add tail with silent blocks (zero heap allocations on RT thread).
            self.in_l.clear();
            self.in_l.resize(IR_BLOCK_SIZE, 0.0);
            self.out_l.resize(IR_BLOCK_SIZE, 0.0);
            for _ in 0..8 {
                let _ = self.left.process(&self.in_l, &mut self.out_l);
                let _ = self.right.process(&self.in_l, &mut self.out_l);
            }
        }
    }

    pub fn process_interleaved(&mut self, interleaved: &mut [f32], mix: f32) {
        if !self.active || mix <= 0.004 || interleaved.len() < 2 {
            return;
        }
        let mix = mix.clamp(0.0, 1.0);
        let dry = 1.0 - mix;
        for chunk in interleaved.chunks_mut(IR_BLOCK_SIZE * 2) {
            let frames = chunk.len() / 2;
            self.in_l.clear();
            self.in_r.clear();
            for pair in chunk.as_chunks::<2>().0 {
                self.in_l.push(pair[0]);
                self.in_r.push(pair[1]);
            }
            self.out_l.resize(frames, 0.0);
            self.out_r.resize(frames, 0.0);
            if self.left.process(&self.in_l, &mut self.out_l).is_ok()
                && self.right.process(&self.in_r, &mut self.out_r).is_ok()
            {
                for (i, pair) in chunk.as_chunks_mut::<2>().0.iter_mut().enumerate() {
                    let wl = if self.out_l[i].is_finite() { self.out_l[i] } else { 0.0 };
                    let wr = if self.out_r[i].is_finite() { self.out_r[i] } else { 0.0 };
                    pair[0] = pair[0] * dry + wl * mix;
                    pair[1] = pair[1] * dry + wr * mix;
                }
            }
        }
    }
}
