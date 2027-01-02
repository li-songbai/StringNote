use super::filters::{Biquad, FilterKind};
use nam_rs::{Model, NamModel};
use serde::{Deserialize, Serialize};
use std::sync::Arc;

pub const MAX_NAM_BYTES: usize = 8 * 1024 * 1024;

#[derive(Clone)]
pub struct ParsedNamModel(pub(crate) Arc<NamModel>);

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NamMetadata {
    pub architecture: String,
    pub sample_rate: Option<u32>,
    pub input_level_dbu: Option<f64>,
    pub output_level_dbu: Option<f64>,
}

pub fn parse_nam_bytes(bytes: &[u8]) -> Result<(ParsedNamModel, NamMetadata), String> {
    if bytes.is_empty() || bytes.len() > MAX_NAM_BYTES {
        return Err("请选择 8 MiB 以内的有效 .nam 模型文件。".into());
    }
    let nam: NamModel = serde_json::from_slice(bytes)
        .map_err(|err| format!("无法解析 .nam 模型文件：{err}"))?;
    // Smoke-test real-time inference on a short impulse before accepting the file.
    let mut probe = Model::from_nam(&nam)
        .map_err(|err| format!("不支持的 .nam 模型架构：{err}"))?;
    let mut test_block = vec![0.0_f32; 256];
    test_block[0] = 0.25;
    test_block[1] = -0.18;
    probe.process_buffer(&mut test_block);
    if !test_block.iter().all(|s| s.is_finite() && s.abs() < 1e4) {
        return Err(".nam 模型试推输出异常（包含非有限或溢出数值）。".into());
    }
    let raw_meta: serde_json::Value = serde_json::from_slice(bytes).unwrap_or_default();
    let architecture = raw_meta
        .get("architecture")
        .and_then(serde_json::Value::as_str)
        .unwrap_or("Unknown")
        .to_string();
    let sample_rate = raw_meta
        .get("sample_rate")
        .and_then(serde_json::Value::as_f64)
        .filter(|sr| *sr > 0.0)
        .map(|sr| sr.round() as u32);
    let meta_obj = raw_meta.get("metadata");
    let input_level_dbu = meta_obj
        .and_then(|m| m.get("input_level_dbu"))
        .and_then(serde_json::Value::as_f64);
    let output_level_dbu = meta_obj
        .and_then(|m| m.get("output_level_dbu"))
        .and_then(serde_json::Value::as_f64);

    Ok((
        ParsedNamModel(Arc::new(nam)),
        NamMetadata {
            architecture,
            sample_rate,
            input_level_dbu,
            output_level_dbu,
        },
    ))
}

pub struct NamProcessor {
    model: Model,
    mono_buf: Vec<f32>,
    dc_x: f32,
    dc_y: f32,
    tone_lpf: Biquad,
}

impl NamProcessor {
    pub fn from_parsed(parsed: &ParsedNamModel) -> Option<Self> {
        let model = Model::from_nam(&parsed.0).ok()?;
        Some(Self {
            model,
            mono_buf: Vec::with_capacity(512),
            dc_x: 0.0,
            dc_y: 0.0,
            tone_lpf: Biquad::design(48_000, 8_500.0, 0.707, 0.0, FilterKind::LowPass),
        })
    }

    pub fn update_tone(&mut self, rate: u32, tone: f32) {
        let cutoff = 2800.0 + tone.clamp(0.0, 1.0) * 11_200.0;
        self.tone_lpf.update(rate, cutoff, 0.707, 0.0, FilterKind::LowPass);
    }

    pub fn reset(&mut self) {
        self.dc_x = 0.0;
        self.dc_y = 0.0;
        self.tone_lpf.reset();
        self.mono_buf.clear();
        self.mono_buf.resize(256, 0.0);
        self.model.process_buffer(&mut self.mono_buf);
    }

    pub fn process_interleaved(&mut self, interleaved: &mut [f32], gain: f32) {
        if interleaved.len() < 2 {
            return;
        }
        // Input trim maps UI gain 0..1 to -6 dB..+12 dB drive into the neural amp capture
        let drive = 10.0_f32.powf((-6.0 + gain.clamp(0.0, 1.0) * 18.0) / 20.0);
        for chunk in interleaved.chunks_mut(512) {
            self.mono_buf.clear();
            for pair in chunk.as_chunks::<2>().0 {
                self.mono_buf.push((pair[0] + pair[1]) * 0.5 * drive);
            }
            self.model.process_buffer(&mut self.mono_buf);
            for (i, pair) in chunk.as_chunks_mut::<2>().0.iter_mut().enumerate() {
                let raw = if self.mono_buf[i].is_finite() {
                    self.mono_buf[i].clamp(-4.0, 4.0)
                } else {
                    0.0
                };
                // Post-NAM DC blocker prevents asymmetric tube captures from biasing EQ/Comp/Reverb
                let dc_free = raw - self.dc_x + 0.996 * self.dc_y;
                self.dc_x = raw;
                self.dc_y = if dc_free.is_finite() { dc_free } else { 0.0 };
                let out = self.tone_lpf.tick(self.dc_y);
                let out = if out.is_finite() { out } else { 0.0 };
                pair[0] = out;
                pair[1] = out;
            }
        }
    }
}
