use super::params::{
    AmpMode, DelaySubdivision, PerformanceSpec, SourceTrait, SustainMode, ToneAmp, ToneCabinetIr,
    ToneCompressor, ToneDspConfig, ToneEq, ToneMacro, ToneModulation, TonePresetSpec, ToneReverb,
    ToneSourceRef,
};
use crate::GuitarTone;

pub fn default_preset_id_for(tone: GuitarTone) -> &'static str {
    match tone {
        GuitarTone::Steel => "builtin:steel-warm-fingerstyle",
        GuitarTone::Nylon => "builtin:nylon-warm",
        GuitarTone::Electric => "builtin:electric-clean",
        GuitarTone::Overdrive => "builtin:electric-blues",
    }
}

pub fn classic_preset_id_for(tone: GuitarTone) -> &'static str {
    match tone {
        GuitarTone::Steel => "builtin:classic-steel",
        GuitarTone::Nylon => "builtin:classic-nylon",
        GuitarTone::Electric => "builtin:classic-electric",
        GuitarTone::Overdrive => "builtin:classic-overdrive",
    }
}

fn builtin_source(asset_id: &str, program: i32, source_trait: SourceTrait) -> ToneSourceRef {
    ToneSourceRef {
        kind: "builtin".into(),
        asset_id: asset_id.into(),
        asset_sha256: None,
        bank: 0,
        program,
        source_trait,
    }
}

fn make_preset(
    id: &str,
    name: &str,
    category: &str,
    source: ToneSourceRef,
    performance: PerformanceSpec,
    dsp: ToneDspConfig,
) -> TonePresetSpec {
    TonePresetSpec {
        schema_version: 1,
        min_engine_version: "2.2.0".into(),
        id: id.into(),
        name: name.into(),
        author: "弦笺".into(),
        category: category.into(),
        favorite: false,
        builtin: true,
        source,
        performance,
        dsp,
    }
    .sanitized()
}

pub fn builtin_presets() -> Vec<TonePresetSpec> {
    let steel_src = || builtin_source("builtin:steel", 25, SourceTrait::AcousticDry);
    let nylon_src = || builtin_source("builtin:nylon", 24, SourceTrait::NylonDry);
    let elec_src = || builtin_source("builtin:electric", 0, SourceTrait::ElectricClean);

    vec![
        make_preset(
            "builtin:steel-warm-fingerstyle",
            "温暖指弹",
            "steel",
            steel_src(),
            PerformanceSpec {
                sustain_mode: SustainMode::NaturalRing,
                pick_intensity: 0.44,
                velocity_spread: 0.65,
                strum_tightness: 0.45,
                palm_mute_depth: 0.68,
                round_robin: true,
                humanize_timing_ms: 2.2,
            },
            ToneDspConfig {
                macro_knobs: ToneMacro { brightness: 0.48, body: 0.62, dynamics: 0.50, space: 0.28, drive: 0.0 },
                eq: ToneEq { hpf_hz: 66.0, low_db: 2.2, mid_hz: 340.0, mid_db: -1.8, high_db: 0.8, presence_db: 0.6 },
                compressor: ToneCompressor { amount: 0.28 },
                cabinet_ir: ToneCabinetIr { asset_id: Some("builtin:ir-dreadnought".into()), mix: 0.34 },
                reverb: ToneReverb { mix: 0.20, room_size: 0.44, damping: 0.58 },
                stereo_width: 0.38,
                ..ToneDspConfig::default()
            },
        ),
        make_preset(
            "builtin:steel-bright-fingerstyle",
            "清亮指弹",
            "steel",
            steel_src(),
            PerformanceSpec {
                sustain_mode: SustainMode::NaturalRing,
                pick_intensity: 0.54,
                velocity_spread: 0.70,
                strum_tightness: 0.52,
                palm_mute_depth: 0.70,
                round_robin: true,
                humanize_timing_ms: 2.0,
            },
            ToneDspConfig {
                macro_knobs: ToneMacro { brightness: 0.72, body: 0.42, dynamics: 0.58, space: 0.26, drive: 0.0 },
                eq: ToneEq { hpf_hz: 84.0, low_db: 0.4, mid_hz: 420.0, mid_db: -2.2, high_db: 2.8, presence_db: 2.0 },
                compressor: ToneCompressor { amount: 0.24 },
                cabinet_ir: ToneCabinetIr { asset_id: Some("builtin:ir-om".into()), mix: 0.36 },
                reverb: ToneReverb { mix: 0.19, room_size: 0.40, damping: 0.45 },
                stereo_width: 0.42,
                ..ToneDspConfig::default()
            },
        ),
        make_preset(
            "builtin:steel-crisp-strum",
            "清脆扫弦",
            "steel",
            steel_src(),
            PerformanceSpec {
                sustain_mode: SustainMode::NaturalRing,
                pick_intensity: 0.64,
                velocity_spread: 0.78,
                strum_tightness: 0.62,
                palm_mute_depth: 0.78,
                round_robin: true,
                humanize_timing_ms: 2.4,
            },
            ToneDspConfig {
                macro_knobs: ToneMacro { brightness: 0.68, body: 0.46, dynamics: 0.68, space: 0.20, drive: 0.0 },
                eq: ToneEq { hpf_hz: 96.0, low_db: -0.8, mid_hz: 360.0, mid_db: -2.5, high_db: 3.0, presence_db: 2.4 },
                compressor: ToneCompressor { amount: 0.38 },
                cabinet_ir: ToneCabinetIr { asset_id: Some("builtin:ir-om".into()), mix: 0.28 },
                reverb: ToneReverb { mix: 0.14, room_size: 0.34, damping: 0.50 },
                stereo_width: 0.45,
                ..ToneDspConfig::default()
            },
        ),
        make_preset(
            "builtin:steel-vocal-accompaniment",
            "弹唱伴奏",
            "steel",
            steel_src(),
            PerformanceSpec {
                sustain_mode: SustainMode::NaturalRing,
                pick_intensity: 0.52,
                velocity_spread: 0.62,
                strum_tightness: 0.55,
                palm_mute_depth: 0.72,
                round_robin: true,
                humanize_timing_ms: 2.0,
            },
            ToneDspConfig {
                macro_knobs: ToneMacro { brightness: 0.52, body: 0.54, dynamics: 0.56, space: 0.22, drive: 0.0 },
                eq: ToneEq { hpf_hz: 82.0, low_db: 1.0, mid_hz: 1350.0, mid_db: -2.8, high_db: 1.4, presence_db: 0.4 },
                compressor: ToneCompressor { amount: 0.42 },
                cabinet_ir: ToneCabinetIr { asset_id: Some("builtin:ir-dreadnought".into()), mix: 0.30 },
                reverb: ToneReverb { mix: 0.16, room_size: 0.38, damping: 0.60 },
                stereo_width: 0.48,
                ..ToneDspConfig::default()
            },
        ),
        make_preset(
            "builtin:nylon-warm",
            "温润尼龙",
            "nylon",
            nylon_src(),
            PerformanceSpec {
                sustain_mode: SustainMode::NaturalRing,
                pick_intensity: 0.48,
                velocity_spread: 0.58,
                strum_tightness: 0.40,
                palm_mute_depth: 0.65,
                round_robin: true,
                humanize_timing_ms: 2.2,
            },
            ToneDspConfig {
                macro_knobs: ToneMacro { brightness: 0.44, body: 0.64, dynamics: 0.48, space: 0.34, drive: 0.0 },
                eq: ToneEq { hpf_hz: 62.0, low_db: 2.4, mid_hz: 290.0, mid_db: -1.0, high_db: 0.5, presence_db: -0.6 },
                compressor: ToneCompressor { amount: 0.18 },
                cabinet_ir: ToneCabinetIr { asset_id: Some("builtin:ir-dreadnought".into()), mix: 0.26 },
                reverb: ToneReverb { mix: 0.26, room_size: 0.54, damping: 0.62 },
                stereo_width: 0.36,
                ..ToneDspConfig::default()
            },
        ),
        make_preset(
            "builtin:nylon-solo",
            "音乐厅独奏",
            "nylon",
            nylon_src(),
            PerformanceSpec {
                sustain_mode: SustainMode::NaturalRing,
                pick_intensity: 0.54,
                velocity_spread: 0.64,
                strum_tightness: 0.44,
                palm_mute_depth: 0.65,
                round_robin: true,
                humanize_timing_ms: 1.8,
            },
            ToneDspConfig {
                macro_knobs: ToneMacro { brightness: 0.60, body: 0.52, dynamics: 0.54, space: 0.42, drive: 0.0 },
                eq: ToneEq { hpf_hz: 68.0, low_db: 1.2, mid_hz: 320.0, mid_db: -1.4, high_db: 2.0, presence_db: 1.2 },
                compressor: ToneCompressor { amount: 0.15 },
                cabinet_ir: ToneCabinetIr { asset_id: Some("builtin:ir-om".into()), mix: 0.24 },
                reverb: ToneReverb { mix: 0.34, room_size: 0.66, damping: 0.48 },
                stereo_width: 0.42,
                ..ToneDspConfig::default()
            },
        ),
        make_preset(
            "builtin:electric-clean",
            "纯净清音",
            "electric",
            elec_src(),
            PerformanceSpec {
                sustain_mode: SustainMode::NaturalRing,
                pick_intensity: 0.52,
                velocity_spread: 0.62,
                strum_tightness: 0.56,
                palm_mute_depth: 0.78,
                round_robin: true,
                humanize_timing_ms: 1.8,
            },
            ToneDspConfig {
                macro_knobs: ToneMacro { brightness: 0.58, body: 0.48, dynamics: 0.55, space: 0.24, drive: 0.12 },
                eq: ToneEq { hpf_hz: 78.0, low_db: 0.8, mid_hz: 460.0, mid_db: -2.2, high_db: 1.8, presence_db: 1.4 },
                compressor: ToneCompressor { amount: 0.34 },
                amp: ToneAmp { mode: AmpMode::Clean, nam_asset_id: None, gain: 0.18, tone: 0.58 },
                cabinet_ir: ToneCabinetIr { asset_id: Some("builtin:ir-us-1x12".into()), mix: 0.78 },
                reverb: ToneReverb { mix: 0.18, room_size: 0.42, damping: 0.52 },
                stereo_width: 0.34,
                ..ToneDspConfig::default()
            },
        ),
        make_preset(
            "builtin:electric-ambient",
            "空间氛围清音",
            "electric",
            elec_src(),
            PerformanceSpec {
                sustain_mode: SustainMode::NaturalRing,
                pick_intensity: 0.48,
                velocity_spread: 0.56,
                strum_tightness: 0.46,
                palm_mute_depth: 0.70,
                round_robin: true,
                humanize_timing_ms: 1.8,
            },
            ToneDspConfig {
                macro_knobs: ToneMacro { brightness: 0.62, body: 0.50, dynamics: 0.52, space: 0.58, drive: 0.10 },
                eq: ToneEq { hpf_hz: 82.0, low_db: 0.6, mid_hz: 520.0, mid_db: -1.8, high_db: 2.2, presence_db: 1.6 },
                compressor: ToneCompressor { amount: 0.40 },
                amp: ToneAmp { mode: AmpMode::Clean, nam_asset_id: None, gain: 0.15, tone: 0.62 },
                cabinet_ir: ToneCabinetIr { asset_id: Some("builtin:ir-us-1x12".into()), mix: 0.76 },
                modulation: ToneModulation { chorus_mix: 0.24, delay_mix: 0.24, delay_subdivision: DelaySubdivision::Dotted8 },
                reverb: ToneReverb { mix: 0.38, room_size: 0.70, damping: 0.44 },
                stereo_width: 0.55,
                ..ToneDspConfig::default()
            },
        ),
        make_preset(
            "builtin:electric-blues",
            "布鲁斯微过载",
            "overdrive",
            elec_src(),
            PerformanceSpec {
                sustain_mode: SustainMode::NaturalRing,
                pick_intensity: 0.58,
                velocity_spread: 0.68,
                strum_tightness: 0.58,
                palm_mute_depth: 0.82,
                round_robin: true,
                humanize_timing_ms: 1.6,
            },
            ToneDspConfig {
                macro_knobs: ToneMacro { brightness: 0.56, body: 0.54, dynamics: 0.60, space: 0.22, drive: 0.46 },
                eq: ToneEq { hpf_hz: 90.0, low_db: 1.2, mid_hz: 780.0, mid_db: 2.4, high_db: 1.0, presence_db: 1.4 },
                compressor: ToneCompressor { amount: 0.22 },
                amp: ToneAmp { mode: AmpMode::Edge, nam_asset_id: None, gain: 0.48, tone: 0.56 },
                cabinet_ir: ToneCabinetIr { asset_id: Some("builtin:ir-us-1x12".into()), mix: 0.92 },
                reverb: ToneReverb { mix: 0.16, room_size: 0.38, damping: 0.56 },
                stereo_width: 0.28,
                ..ToneDspConfig::default()
            },
        ),
        make_preset(
            "builtin:electric-rock",
            "摇滚紧实失真",
            "overdrive",
            elec_src(),
            PerformanceSpec {
                sustain_mode: SustainMode::NaturalRing,
                pick_intensity: 0.66,
                velocity_spread: 0.64,
                strum_tightness: 0.68,
                palm_mute_depth: 0.88,
                round_robin: true,
                humanize_timing_ms: 1.4,
            },
            ToneDspConfig {
                macro_knobs: ToneMacro { brightness: 0.62, body: 0.58, dynamics: 0.68, space: 0.16, drive: 0.78 },
                eq: ToneEq { hpf_hz: 108.0, low_db: 1.6, mid_hz: 680.0, mid_db: 1.8, high_db: 1.8, presence_db: 2.2 },
                compressor: ToneCompressor { amount: 0.18 },
                amp: ToneAmp { mode: AmpMode::Lead, nam_asset_id: None, gain: 0.78, tone: 0.62 },
                cabinet_ir: ToneCabinetIr { asset_id: Some("builtin:ir-uk-4x12".into()), mix: 0.96 },
                reverb: ToneReverb { mix: 0.12, room_size: 0.32, damping: 0.62 },
                stereo_width: 0.26,
                ..ToneDspConfig::default()
            },
        ),
        make_preset(
            "builtin:classic-steel",
            "经典木吉他（原版）",
            "steel",
            steel_src(),
            PerformanceSpec::classic(),
            ToneDspConfig { legacy_classic: true, ..ToneDspConfig::default() },
        ),
        make_preset(
            "builtin:classic-nylon",
            "经典尼龙（原版）",
            "nylon",
            nylon_src(),
            PerformanceSpec::classic(),
            ToneDspConfig { legacy_classic: true, ..ToneDspConfig::default() },
        ),
        make_preset(
            "builtin:classic-electric",
            "经典电清音（原版）",
            "electric",
            elec_src(),
            PerformanceSpec::classic(),
            ToneDspConfig { legacy_classic: true, ..ToneDspConfig::default() },
        ),
        make_preset(
            "builtin:classic-overdrive",
            "经典过载（原版）",
            "overdrive",
            elec_src(),
            PerformanceSpec::classic(),
            ToneDspConfig { legacy_classic: true, ..ToneDspConfig::default() },
        ),
    ]
}
