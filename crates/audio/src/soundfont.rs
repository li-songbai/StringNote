use crate::{
    PreparedTrack,
    dsp::{PerformanceSpec, ToneDspAssets, ToneDspConfig},
};
use std::sync::{
    Arc, RwLock,
    atomic::{AtomicU64, Ordering},
};
use stringnote_score::TabPlaybackStep;

mod calibration;
mod inspect;
mod performance;
mod render;
mod resolve;
mod validate;
mod voice;
#[cfg(test)]
mod tests;

pub use calibration::{
    ToneCalibration, gain_for_k_rms, k_weighted_rms, match_chord_loudness_gain,
    render_guitar_note_samples, render_guitar_note_samples_for_key,
    render_guitar_note_samples_resolved, select_preset,
};
pub(crate) use calibration::soft_limit;
pub use inspect::{Sf2PresetInfo, inspect_soundfont};
pub use render::{render_tab_dry_pcm, render_tab_resolved};
pub use resolve::{
    MAX_RESOLVED_TONE_CACHE, ResolvedTone, ToneExistsFn, ToneResolverFn, build_resolved_tone,
    build_resolved_tone_uncalibrated, builtin_soundfont, clear_registered_presets,
    invalidate_resolved_preset, register_resolved_preset, resolve_guitar_tone, resolve_tone_key,
    set_category_default_preset, set_tone_exists_fn, set_tone_resolver, tone_key_exists,
    tone_registry_version, unregister_preset,
};
pub use validate::{CustomSoundFont, MAX_CUSTOM_SOUNDFONT_BYTES};
use calibration::calibrate_bank;

pub(crate) const SAMPLE_RATE: u32 = 48_000;
pub(super) const BEND_RANGE: i32 = 12;
/// 15 isolated MIDI melody channels (skipping GM percussion channel 9).
pub(super) const MELODY_CHANNELS: [i32; 15] = [0, 1, 2, 3, 4, 5, 6, 7, 8, 10, 11, 12, 13, 14, 15];

static OVERRIDES: RwLock<[Option<(CustomSoundFont, ToneCalibration)>; 4]> =
    RwLock::new([None, None, None, None]);
static CUSTOM_SOUNDFONT_VERSION: AtomicU64 = AtomicU64::new(0);

pub fn custom_soundfont_version() -> u64 {
    CUSTOM_SOUNDFONT_VERSION
        .load(Ordering::Acquire)
        .wrapping_add(tone_registry_version())
}

#[derive(Clone)]
pub struct PreparedCustomSoundFont(CustomSoundFont, ToneCalibration);

pub fn prepare_custom_soundfont(
    tone: GuitarTone,
    font: CustomSoundFont,
) -> Result<PreparedCustomSoundFont, String> {
    let program = tone.program(true);
    let calibration = calibrate_bank(&font.0, program, tone, true)?;
    Ok(PreparedCustomSoundFont(font, calibration))
}

pub fn apply_prepared_custom_soundfont(
    tone: GuitarTone,
    font: Option<PreparedCustomSoundFont>,
) -> Result<(), String> {
    let entry = font.map(|PreparedCustomSoundFont(font, calibration)| (font, calibration));
    OVERRIDES.write().map_err(|_| "音色槽暂不可用。")?[tone.slot()] = entry;
    CUSTOM_SOUNDFONT_VERSION.fetch_add(1, Ordering::AcqRel);
    resolve::bump_tone_registry_version();
    Ok(())
}

pub fn set_custom_soundfont(tone: GuitarTone, font: Option<CustomSoundFont>) -> Result<(), String> {
    let prepared = font
        .map(|font| prepare_custom_soundfont(tone, font))
        .transpose()?;
    apply_prepared_custom_soundfont(tone, prepared)
}

pub(super) fn legacy_override_as_resolved(tone: GuitarTone) -> Result<Option<Arc<ResolvedTone>>, String> {
    let guard = OVERRIDES.read().map_err(|_| "音色槽暂不可用。")?;
    let Some((font, calibration)) = &guard[tone.slot()] else {
        return Ok(None);
    };
    let (bank_number, patch_number) = select_preset(&font.0, tone.program(true))?;
    Ok(Some(Arc::new(ResolvedTone {
        preset_id: format!("legacy:{}", tone.as_str()),
        revision_hash: CUSTOM_SOUNDFONT_VERSION.load(Ordering::Acquire),
        category: tone,
        bank: Arc::clone(&font.0),
        bank_number,
        patch_number,
        custom_sf2: true,
        performance: PerformanceSpec::classic(),
        dsp: ToneDspConfig { legacy_classic: true, ..ToneDspConfig::default() },
        dsp_assets: ToneDspAssets::default(),
        calibration: *calibration,
    })))
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Hash)]
pub enum GuitarTone {
    #[default]
    Steel,
    Nylon,
    Electric,
    Overdrive,
}

impl GuitarTone {
    pub(super) fn slot(self) -> usize {
        match self { Self::Steel => 0, Self::Nylon => 1, Self::Electric => 2, Self::Overdrive => 3 }
    }

    pub fn as_str(self) -> &'static str {
        match self {
            Self::Steel => "steel",
            Self::Nylon => "nylon",
            Self::Electric => "electric",
            Self::Overdrive => "overdrive",
        }
    }

    fn program(self, custom: bool) -> i32 {
        match self {
            Self::Steel => 25,
            Self::Nylon => 24,
            Self::Electric => 27,
            Self::Overdrive => if custom { 29 } else { 27 },
        }
    }
}

pub(super) fn render_tab_preview(
    steps: impl IntoIterator<Item = TabPlaybackStep>,
    bpm: f64,
    tone: GuitarTone,
) -> Result<PreparedTrack, String> {
    let resolved = resolve_guitar_tone(tone)?;
    render_tab_resolved(steps, bpm, &resolved, None)?
        .ok_or_else(|| "当前谱段没有可试听的音符。".into())
}

pub(super) fn render_tab_preview_for_key(
    steps: impl IntoIterator<Item = TabPlaybackStep>,
    bpm: f64,
    tone_key: &str,
) -> Result<PreparedTrack, String> {
    let resolved = resolve_tone_key(tone_key)?;
    render_tab_resolved(steps, bpm, &resolved, None)?
        .ok_or_else(|| "当前谱段没有可试听的音符。".into())
}

pub(super) fn render_tab_window(
    steps: impl IntoIterator<Item = TabPlaybackStep>,
    bpm: f64,
    tone: GuitarTone,
    start: f64,
    end: f64,
) -> Result<Option<PreparedTrack>, String> {
    let resolved = resolve_guitar_tone(tone)?;
    render_tab_window_resolved(steps, bpm, &resolved, start, end)
}

pub(super) fn render_tab_window_for_key(
    steps: impl IntoIterator<Item = TabPlaybackStep>,
    bpm: f64,
    tone_key: &str,
    start: f64,
    end: f64,
) -> Result<Option<PreparedTrack>, String> {
    let resolved = resolve_tone_key(tone_key)?;
    render_tab_window_resolved(steps, bpm, &resolved, start, end)
}

fn render_tab_window_resolved(
    steps: impl IntoIterator<Item = TabPlaybackStep>,
    bpm: f64,
    resolved: &ResolvedTone,
    start: f64,
    end: f64,
) -> Result<Option<PreparedTrack>, String> {
    if end <= 0.0 {
        return Ok(None);
    }
    let rate = f64::from(SAMPLE_RATE);
    let first = ((start.max(0.0) * rate).floor() as usize).saturating_sub(1);
    let end = ((end * rate).ceil() as usize).saturating_add(1);
    render_tab_resolved(steps, bpm, resolved, Some(first..end))
}
