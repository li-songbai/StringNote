use crate::GuitarTone;
use serde::{Deserialize, Serialize};

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SustainMode {
    #[default]
    NaturalRing,
    StrictWritten,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum AmpMode {
    #[default]
    Off,
    Clean,
    Edge,
    Crunch,
    Lead,
    Nam,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum DelaySubdivision {
    Quarter,
    Eighth,
    #[default]
    Dotted8,
    Triplet,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SourceTrait {
    #[default]
    AcousticDry,
    NylonDry,
    ElectricClean,
    ElectricDi,
    ProcessedExternal,
}

#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct ToneMacro {
    pub brightness: f32,
    pub body: f32,
    pub dynamics: f32,
    pub space: f32,
    pub drive: f32,
}

impl Default for ToneMacro {
    fn default() -> Self {
        Self {
            brightness: 0.5,
            body: 0.5,
            dynamics: 0.5,
            space: 0.25,
            drive: 0.0,
        }
    }
}

impl ToneMacro {
    pub fn sanitized(self) -> Self {
        let clamp = |v: f32, def: f32| if v.is_finite() { v.clamp(0.0, 1.0) } else { def };
        Self {
            brightness: clamp(self.brightness, 0.5),
            body: clamp(self.body, 0.5),
            dynamics: clamp(self.dynamics, 0.5),
            space: clamp(self.space, 0.25),
            drive: clamp(self.drive, 0.0),
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct ToneEq {
    pub hpf_hz: f32,
    pub low_db: f32,
    pub mid_hz: f32,
    pub mid_db: f32,
    pub high_db: f32,
    pub presence_db: f32,
}

impl Default for ToneEq {
    fn default() -> Self {
        Self {
            hpf_hz: 70.0,
            low_db: 0.0,
            mid_hz: 400.0,
            mid_db: 0.0,
            high_db: 0.0,
            presence_db: 0.0,
        }
    }
}

impl ToneEq {
    pub fn sanitized(self) -> Self {
        let clamp = |v: f32, lo: f32, hi: f32, def: f32| {
            if v.is_finite() { v.clamp(lo, hi) } else { def }
        };
        Self {
            hpf_hz: clamp(self.hpf_hz, 25.0, 220.0, 70.0),
            low_db: clamp(self.low_db, -12.0, 12.0, 0.0),
            mid_hz: clamp(self.mid_hz, 160.0, 2800.0, 400.0),
            mid_db: clamp(self.mid_db, -12.0, 12.0, 0.0),
            high_db: clamp(self.high_db, -12.0, 12.0, 0.0),
            presence_db: clamp(self.presence_db, -12.0, 12.0, 0.0),
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct ToneCompressor {
    pub amount: f32,
}

impl Default for ToneCompressor {
    fn default() -> Self {
        Self { amount: 0.25 }
    }
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct ToneAmp {
    pub mode: AmpMode,
    pub nam_asset_id: Option<String>,
    pub gain: f32,
    pub tone: f32,
}

impl Default for ToneAmp {
    fn default() -> Self {
        Self {
            mode: AmpMode::Off,
            nam_asset_id: None,
            gain: 0.0,
            tone: 0.5,
        }
    }
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct ToneCabinetIr {
    pub asset_id: Option<String>,
    pub mix: f32,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct ToneModulation {
    pub chorus_mix: f32,
    pub delay_mix: f32,
    pub delay_subdivision: DelaySubdivision,
}

#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct ToneReverb {
    pub mix: f32,
    pub room_size: f32,
    pub damping: f32,
}

impl Default for ToneReverb {
    fn default() -> Self {
        Self {
            mix: 0.18,
            room_size: 0.42,
            damping: 0.55,
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct PerformanceSpec {
    pub sustain_mode: SustainMode,
    pub pick_intensity: f32,
    pub velocity_spread: f32,
    pub strum_tightness: f32,
    pub palm_mute_depth: f32,
    pub round_robin: bool,
    pub humanize_timing_ms: f32,
}

impl Default for PerformanceSpec {
    fn default() -> Self {
        Self {
            sustain_mode: SustainMode::NaturalRing,
            pick_intensity: 0.52,
            velocity_spread: 0.60,
            strum_tightness: 0.50,
            palm_mute_depth: 0.72,
            round_robin: true,
            humanize_timing_ms: 2.2,
        }
    }
}

impl PerformanceSpec {
    pub fn classic() -> Self {
        Self {
            sustain_mode: SustainMode::StrictWritten,
            pick_intensity: 0.65,
            velocity_spread: 0.0,
            strum_tightness: 0.5,
            palm_mute_depth: 0.45,
            round_robin: false,
            humanize_timing_ms: 0.0,
        }
    }

    pub fn sanitized(self) -> Self {
        let clamp = |v: f32, lo: f32, hi: f32, def: f32| {
            if v.is_finite() { v.clamp(lo, hi) } else { def }
        };
        Self {
            sustain_mode: self.sustain_mode,
            pick_intensity: clamp(self.pick_intensity, 0.0, 1.0, 0.52),
            velocity_spread: clamp(self.velocity_spread, 0.0, 1.0, 0.60),
            strum_tightness: clamp(self.strum_tightness, 0.0, 1.0, 0.50),
            palm_mute_depth: clamp(self.palm_mute_depth, 0.0, 1.0, 0.72),
            round_robin: self.round_robin,
            humanize_timing_ms: clamp(self.humanize_timing_ms, 0.0, 8.0, 2.2),
        }
    }
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct ToneDspConfig {
    pub bypass: bool,
    pub legacy_classic: bool,
    #[serde(rename = "macro")]
    pub macro_knobs: ToneMacro,
    pub eq: ToneEq,
    pub compressor: ToneCompressor,
    pub amp: ToneAmp,
    pub cabinet_ir: ToneCabinetIr,
    pub modulation: ToneModulation,
    pub reverb: ToneReverb,
    pub stereo_width: f32,
}

impl Default for ToneDspConfig {
    fn default() -> Self {
        Self {
            bypass: false,
            legacy_classic: false,
            macro_knobs: ToneMacro::default(),
            eq: ToneEq::default(),
            compressor: ToneCompressor::default(),
            amp: ToneAmp::default(),
            cabinet_ir: ToneCabinetIr::default(),
            modulation: ToneModulation::default(),
            reverb: ToneReverb::default(),
            stereo_width: 0.30,
        }
    }
}

impl ToneDspConfig {
    pub fn sanitized(&self) -> Self {
        let clamp = |v: f32, lo: f32, hi: f32, def: f32| {
            if v.is_finite() { v.clamp(lo, hi) } else { def }
        };
        Self {
            bypass: self.bypass,
            legacy_classic: self.legacy_classic,
            macro_knobs: self.macro_knobs.sanitized(),
            eq: self.eq.sanitized(),
            compressor: ToneCompressor {
                amount: clamp(self.compressor.amount, 0.0, 1.0, 0.25),
            },
            amp: ToneAmp {
                mode: self.amp.mode,
                nam_asset_id: self.amp.nam_asset_id.clone().filter(|id| !id.trim().is_empty()),
                gain: clamp(self.amp.gain, 0.0, 1.0, 0.0),
                tone: clamp(self.amp.tone, 0.0, 1.0, 0.5),
            },
            cabinet_ir: ToneCabinetIr {
                asset_id: self.cabinet_ir.asset_id.clone().filter(|id| !id.trim().is_empty()),
                mix: clamp(self.cabinet_ir.mix, 0.0, 1.0, 0.0),
            },
            modulation: ToneModulation {
                chorus_mix: clamp(self.modulation.chorus_mix, 0.0, 1.0, 0.0),
                delay_mix: clamp(self.modulation.delay_mix, 0.0, 0.75, 0.0),
                delay_subdivision: self.modulation.delay_subdivision,
            },
            reverb: ToneReverb {
                mix: clamp(self.reverb.mix, 0.0, 0.85, 0.18),
                room_size: clamp(self.reverb.room_size, 0.1, 0.95, 0.42),
                damping: clamp(self.reverb.damping, 0.05, 0.95, 0.55),
            },
            stereo_width: clamp(self.stereo_width, 0.0, 1.0, 0.30),
        }
    }

    /// Extracts an allocation-free `Copy` parameter snapshot for real-time audio callbacks (P2-2).
    pub fn live_params(&self) -> LiveDspParams {
        let clamp = |v: f32, lo: f32, hi: f32, def: f32| {
            if v.is_finite() { v.clamp(lo, hi) } else { def }
        };
        LiveDspParams {
            bypass: self.bypass,
            legacy_classic: self.legacy_classic,
            eq: self.eq.sanitized(),
            compressor_amount: clamp(self.compressor.amount, 0.0, 1.0, 0.25),
            amp_mode: self.amp.mode,
            amp_gain: clamp(self.amp.gain, 0.0, 1.0, 0.0),
            amp_tone: clamp(self.amp.tone, 0.0, 1.0, 0.5),
            cabinet_ir_mix: clamp(self.cabinet_ir.mix, 0.0, 1.0, 0.0),
            modulation: ToneModulation {
                chorus_mix: clamp(self.modulation.chorus_mix, 0.0, 1.0, 0.0),
                delay_mix: clamp(self.modulation.delay_mix, 0.0, 0.75, 0.0),
                delay_subdivision: self.modulation.delay_subdivision,
            },
            reverb: ToneReverb {
                mix: clamp(self.reverb.mix, 0.0, 0.85, 0.18),
                room_size: clamp(self.reverb.room_size, 0.1, 0.95, 0.42),
                damping: clamp(self.reverb.damping, 0.05, 0.95, 0.55),
            },
            stereo_width: clamp(self.stereo_width, 0.0, 1.0, 0.30),
        }
    }
}

/// Zero-allocation `Copy` DSP parameter bundle used inside the real-time audio thread.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct LiveDspParams {
    pub bypass: bool,
    pub legacy_classic: bool,
    pub eq: ToneEq,
    pub compressor_amount: f32,
    pub amp_mode: AmpMode,
    pub amp_gain: f32,
    pub amp_tone: f32,
    pub cabinet_ir_mix: f32,
    pub modulation: ToneModulation,
    pub reverb: ToneReverb,
    pub stereo_width: f32,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ToneSourceRef {
    pub kind: String,
    pub asset_id: String,
    #[serde(default)]
    pub asset_sha256: Option<String>,
    #[serde(default)]
    pub bank: i32,
    #[serde(default)]
    pub program: i32,
    #[serde(default)]
    pub source_trait: SourceTrait,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TonePresetSpec {
    #[serde(default = "default_schema_version")]
    pub schema_version: u32,
    #[serde(default = "default_min_engine_version")]
    pub min_engine_version: String,
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub author: String,
    pub category: String,
    #[serde(default)]
    pub favorite: bool,
    #[serde(default)]
    pub builtin: bool,
    pub source: ToneSourceRef,
    #[serde(default)]
    pub performance: PerformanceSpec,
    #[serde(default)]
    pub dsp: ToneDspConfig,
}

fn default_schema_version() -> u32 {
    1
}

fn default_min_engine_version() -> String {
    "2.2.0".into()
}

impl TonePresetSpec {
    pub fn category_tone(&self) -> GuitarTone {
        match self.category.as_str() {
            "nylon" => GuitarTone::Nylon,
            "electric" => GuitarTone::Electric,
            "overdrive" => GuitarTone::Overdrive,
            _ => GuitarTone::Steel,
        }
    }

    pub fn sanitized(mut self) -> Self {
        self.schema_version = 1;
        self.performance = self.performance.sanitized();
        self.dsp = self.dsp.sanitized();
        self.source.bank = self.source.bank.clamp(0, 128);
        self.source.program = self.source.program.clamp(0, 127);
        self
    }

    pub fn revision_hash(&self) -> u64 {
        let bytes = serde_json::to_vec(self).unwrap_or_default();
        let mut hash: u64 = 0xcbf2_9ce4_8422_2325;
        for byte in bytes {
            hash ^= u64::from(byte);
            hash = hash.wrapping_mul(0x0100_0000_01b3);
        }
        hash
    }
}
