use super::{
    GuitarTone,
    calibration::{ToneCalibration, calibrate_resolved, select_preset},
};
use crate::dsp::{
    PerformanceSpec, ToneDspAssets, ToneDspConfig, TonePresetSpec, builtin_presets,
    default_preset_id_for,
};
use rustysynth::SoundFont;
use std::{
    collections::HashMap,
    io::Cursor,
    sync::{
        Arc, OnceLock, RwLock,
        atomic::{AtomicU64, Ordering},
    },
};

/// Maximum number of resolved custom/external presets pinned in the global audio registry.
/// Bounds resident external SF2 / IR / NAM references strictly to match the 2-SF2 RAM cap (T05).
pub const MAX_RESOLVED_TONE_CACHE: usize = 2;
const MAX_CALIBRATION_CACHE: usize = 128;

pub type ToneResolverFn =
    Arc<dyn Fn(&str) -> Result<Option<Arc<ResolvedTone>>, String> + Send + Sync>;
pub type ToneExistsFn = Arc<dyn Fn(&str) -> bool + Send + Sync>;

#[derive(Clone)]
pub struct ResolvedTone {
    pub preset_id: String,
    pub revision_hash: u64,
    pub category: GuitarTone,
    pub bank: Arc<SoundFont>,
    pub bank_number: i32,
    pub patch_number: i32,
    pub custom_sf2: bool,
    pub performance: PerformanceSpec,
    pub dsp: ToneDspConfig,
    pub dsp_assets: ToneDspAssets,
    pub calibration: ToneCalibration,
}

#[derive(Default)]
struct RegistryState {
    category_defaults: [Option<String>; 4],
    /// Strictly bounded LRU (`<= MAX_RESOLVED_TONE_CACHE`) for resolved custom/external presets.
    resolved_lru: Vec<(String, Arc<ResolvedTone>)>,
    /// Lightweight 16-byte calibration memo keyed by `(preset_id, revision_hash)`.
    calibration_cache: HashMap<(String, u64), ToneCalibration>,
    /// Lazy on-demand loader installed by `ToneStore` so startup never loads all SF2/IR/NAM assets.
    resolver: Option<ToneResolverFn>,
    /// Fast metadata-only existence probe so `validate_tone_key` never loads SF2 or thrashes LRU.
    exists_fn: Option<ToneExistsFn>,
    /// Monotonic invalidation epochs preventing stale off-lock loads from poisoning caches (P1-3).
    reset_epoch: u64,
    preset_epochs: HashMap<String, u64>,
}

impl RegistryState {
    fn bump_preset_epoch(&mut self, key: &str) {
        let next = self.preset_epochs.get(key).copied().unwrap_or(0).wrapping_add(1);
        if self.preset_epochs.len() >= 256 && !self.preset_epochs.contains_key(key) {
            self.reset_epoch = self.reset_epoch.wrapping_add(1);
            self.preset_epochs.clear();
        }
        self.preset_epochs.insert(key.to_string(), next);
    }

    fn epoch_snapshot(&self, key: &str) -> (u64, u64) {
        (self.reset_epoch, self.preset_epochs.get(key).copied().unwrap_or(0))
    }

    fn lru_get(&mut self, key: &str) -> Option<Arc<ResolvedTone>> {
        let idx = self.resolved_lru.iter().position(|(k, _)| k == key)?;
        let item = self.resolved_lru.remove(idx);
        let val = Arc::clone(&item.1);
        self.resolved_lru.push(item);
        Some(val)
    }

    fn lru_put(&mut self, key: String, val: Arc<ResolvedTone>) {
        self.resolved_lru.retain(|(k, _)| k != &key);
        self.resolved_lru.push((key, val));
        while self.resolved_lru.len() > MAX_RESOLVED_TONE_CACHE {
            self.resolved_lru.remove(0);
        }
    }

    fn lru_remove(&mut self, key: &str) {
        self.resolved_lru.retain(|(k, _)| k != key);
    }
}

static REGISTRY: OnceLock<RwLock<RegistryState>> = OnceLock::new();
static BUILTIN_CACHE: OnceLock<RwLock<HashMap<String, Arc<ResolvedTone>>>> = OnceLock::new();
static TONE_REGISTRY_VERSION: AtomicU64 = AtomicU64::new(1);

fn registry() -> &'static RwLock<RegistryState> {
    REGISTRY.get_or_init(|| RwLock::new(RegistryState::default()))
}

fn builtin_cache() -> &'static RwLock<HashMap<String, Arc<ResolvedTone>>> {
    BUILTIN_CACHE.get_or_init(|| RwLock::new(HashMap::new()))
}

pub fn tone_registry_version() -> u64 {
    TONE_REGISTRY_VERSION.load(Ordering::Acquire)
}

pub(super) fn bump_tone_registry_version() {
    TONE_REGISTRY_VERSION.fetch_add(1, Ordering::AcqRel);
}

pub fn builtin_soundfont(asset_id: &str) -> Result<Arc<SoundFont>, String> {
    static STEEL: OnceLock<Result<Arc<SoundFont>, String>> = OnceLock::new();
    static NYLON: OnceLock<Result<Arc<SoundFont>, String>> = OnceLock::new();
    static ELECTRIC: OnceLock<Result<Arc<SoundFont>, String>> = OnceLock::new();

    let (slot, bytes): (&OnceLock<Result<Arc<SoundFont>, String>>, &[u8]) = match asset_id {
        "builtin:nylon" => (
            &NYLON,
            include_bytes!("../../../../assets/SoundFonts/guitar_nylon.sf2"),
        ),
        "builtin:electric" | "builtin:overdrive" => (
            &ELECTRIC,
            include_bytes!("../../../../assets/SoundFonts/guitar_electric_clean.sf2"),
        ),
        _ => (
            &STEEL,
            include_bytes!("../../../../assets/SoundFonts/guitar_acoustic.sf2"),
        ),
    };
    slot.get_or_init(|| {
        SoundFont::new(&mut Cursor::new(bytes))
            .map(Arc::new)
            .map_err(|err| err.to_string())
    })
    .as_ref()
    .map(Arc::clone)
    .map_err(Clone::clone)
}

fn fallback_builtin_for_category(category: GuitarTone) -> (&'static str, i32) {
    match category {
        GuitarTone::Nylon => ("builtin:nylon", 24),
        GuitarTone::Electric | GuitarTone::Overdrive => ("builtin:electric", 0),
        GuitarTone::Steel => ("builtin:steel", 25),
    }
}

fn resolve_bank_for_spec(
    spec: &TonePresetSpec,
    external_sf2: Option<Arc<SoundFont>>,
) -> Result<(Arc<SoundFont>, bool, i32, i32, bool), String> {
    if let Some(sf2) = external_sf2 {
        let exact = sf2.get_presets().iter().any(|p| {
            p.get_bank_number() == spec.source.bank && p.get_patch_number() == spec.source.program
        });
        let (bn, pn) = if exact {
            (spec.source.bank, spec.source.program)
        } else {
            select_preset(&sf2, spec.source.program)?
        };
        return Ok((sf2, true, bn, pn, false));
    }
    let category = spec.category_tone();
    let (asset_id, program, fell_back) = if spec.source.asset_id.starts_with("builtin:") {
        (spec.source.asset_id.as_str(), spec.source.program, false)
    } else {
        let (fb_id, fb_prog) = fallback_builtin_for_category(category);
        (fb_id, fb_prog, true)
    };
    let sf2 = builtin_soundfont(asset_id)?;
    let (bn, pn) = select_preset(&sf2, program)?;
    Ok((sf2, false, bn, pn, fell_back))
}

/// Builds a lightweight uncalibrated `ResolvedTone` for Tone Studio live drafting (skips the 8-render
/// formal calibration and leaves the global `calibration_cache` untouched).
pub fn build_resolved_tone_uncalibrated(
    spec: &TonePresetSpec,
    external_sf2: Option<Arc<SoundFont>>,
    dsp_assets: ToneDspAssets,
) -> Result<Arc<ResolvedTone>, String> {
    let spec = spec.clone().sanitized();
    let category = spec.category_tone();
    let rev_hash = spec.revision_hash();
    let (bank, custom_sf2, bank_number, patch_number, _) = resolve_bank_for_spec(&spec, external_sf2)?;
    Ok(Arc::new(ResolvedTone {
        preset_id: spec.id,
        revision_hash: rev_hash,
        category,
        bank,
        bank_number,
        patch_number,
        custom_sf2,
        performance: spec.performance,
        dsp: spec.dsp,
        dsp_assets,
        calibration: ToneCalibration {
            chord_studio_on: 1.0,
            chord_studio_off: 1.0,
            note_studio_on: 1.0,
            note_studio_off: 1.0,
        },
    }))
}

/// Builds a fully calibrated `ResolvedTone` from a preset specification and resolved assets.
/// Reuses cached 16-byte K-weighted loudness calibration when `(preset_id, revision_hash)` matches.
pub fn build_resolved_tone(
    spec: &TonePresetSpec,
    external_sf2: Option<Arc<SoundFont>>,
    dsp_assets: ToneDspAssets,
) -> Result<Arc<ResolvedTone>, String> {
    let spec = spec.clone().sanitized();
    let category = spec.category_tone();
    let rev_hash = spec.revision_hash();
    let (bank, custom_sf2, bank_number, patch_number, fell_back) =
        resolve_bank_for_spec(&spec, external_sf2)?;
    let (cached_cal, cal_epoch) = if !spec.id.is_empty() && !fell_back {
        registry()
            .read()
            .ok()
            .map(|reg| {
                (
                    reg.calibration_cache.get(&(spec.id.clone(), rev_hash)).copied(),
                    reg.epoch_snapshot(&spec.id),
                )
            })
            .unwrap_or((None, (0, 0)))
    } else {
        (None, (0, 0))
    };
    let calibration = match cached_cal {
        Some(cal) => cal,
        None => {
            let cal = calibrate_resolved(
                &bank,
                bank_number,
                patch_number,
                category,
                custom_sf2,
                spec.performance,
                &spec.dsp,
                &dsp_assets,
            )?;
            if !spec.id.is_empty()
                && !fell_back
                && let Ok(mut reg) = registry().write()
                && reg.epoch_snapshot(&spec.id) == cal_epoch
            {
                if reg.calibration_cache.len() >= MAX_CALIBRATION_CACHE {
                    reg.calibration_cache.clear();
                }
                reg.calibration_cache.insert((spec.id.clone(), rev_hash), cal);
            }
            cal
        }
    };
    Ok(Arc::new(ResolvedTone {
        preset_id: spec.id.clone(),
        revision_hash: rev_hash,
        category,
        bank,
        bank_number,
        patch_number,
        custom_sf2,
        performance: spec.performance,
        dsp: spec.dsp,
        dsp_assets,
        calibration,
    }))
}

pub fn set_tone_resolver(resolver: Option<ToneResolverFn>) -> Result<(), String> {
    let mut reg = registry().write().map_err(|_| "音色注册表暂不可用。")?;
    reg.resolver = resolver;
    reg.resolved_lru.clear();
    reg.calibration_cache.clear();
    reg.reset_epoch = reg.reset_epoch.wrapping_add(1);
    reg.preset_epochs.clear();
    bump_tone_registry_version();
    Ok(())
}

pub fn set_tone_exists_fn(exists_fn: Option<ToneExistsFn>) -> Result<(), String> {
    let mut reg = registry().write().map_err(|_| "音色注册表暂不可用。")?;
    reg.exists_fn = exists_fn;
    Ok(())
}

/// Fast O(1) metadata-only tone key check (never reads SF2/IR/NAM from disk or mutates LRU).
pub fn tone_key_exists(key: &str) -> bool {
    if matches!(key, "steel" | "nylon" | "electric" | "overdrive") {
        return true;
    }
    if builtin_presets().iter().any(|p| p.id == key) {
        return true;
    }
    let exists_cb = registry().read().ok().and_then(|reg| {
        if reg.resolved_lru.iter().any(|(k, _)| k == key) {
            return Some(None);
        }
        reg.exists_fn.clone().map(Some)
    });
    match exists_cb {
        Some(None) => true,
        Some(Some(cb)) => cb(key),
        None => false,
    }
}

pub fn register_resolved_preset(resolved: Arc<ResolvedTone>) -> Result<(), String> {
    let mut reg = registry().write().map_err(|_| "音色注册表暂不可用。")?;
    reg.bump_preset_epoch(&resolved.preset_id);
    reg.lru_put(resolved.preset_id.clone(), resolved);
    bump_tone_registry_version();
    Ok(())
}

pub fn invalidate_resolved_preset(preset_id: &str) -> Result<(), String> {
    let mut reg = registry().write().map_err(|_| "音色注册表暂不可用。")?;
    reg.bump_preset_epoch(preset_id);
    reg.lru_remove(preset_id);
    reg.calibration_cache.retain(|(id, _), _| id != preset_id);
    bump_tone_registry_version();
    Ok(())
}

pub fn unregister_preset(preset_id: &str) -> Result<(), String> {
    let mut reg = registry().write().map_err(|_| "音色注册表暂不可用。")?;
    reg.bump_preset_epoch(preset_id);
    reg.lru_remove(preset_id);
    reg.calibration_cache.retain(|(id, _), _| id != preset_id);
    for slot in &mut reg.category_defaults {
        if slot.as_deref() == Some(preset_id) {
            *slot = None;
        }
    }
    bump_tone_registry_version();
    Ok(())
}

pub fn set_category_default_preset(category: GuitarTone, preset_id: Option<String>) -> Result<(), String> {
    let mut reg = registry().write().map_err(|_| "音色注册表暂不可用。")?;
    reg.category_defaults[category.slot()] = preset_id;
    bump_tone_registry_version();
    Ok(())
}

pub fn clear_registered_presets() -> Result<(), String> {
    let mut reg = registry().write().map_err(|_| "音色注册表暂不可用。")?;
    reg.resolved_lru.clear();
    reg.calibration_cache.clear();
    reg.category_defaults = [None, None, None, None];
    reg.resolver = None;
    reg.exists_fn = None;
    reg.reset_epoch = reg.reset_epoch.wrapping_add(1);
    reg.preset_epochs.clear();
    bump_tone_registry_version();
    Ok(())
}

fn resolve_builtin_by_id(preset_id: &str) -> Result<Option<Arc<ResolvedTone>>, String> {
    if let Some(hit) = builtin_cache()
        .read()
        .ok()
        .and_then(|cache| cache.get(preset_id).cloned())
    {
        return Ok(Some(hit));
    }
    let Some(spec) = builtin_presets().into_iter().find(|p| p.id == preset_id) else {
        return Ok(None);
    };
    let resolved = build_resolved_tone(&spec, None, ToneDspAssets::default())?;
    if let Ok(mut cache) = builtin_cache().write() {
        cache.insert(preset_id.to_string(), Arc::clone(&resolved));
    }
    Ok(Some(resolved))
}

/// Resolves a legacy `GuitarTone` slot:
/// 1. Explicit Tone Studio category default ALWAYS takes precedence (fixes T01).
/// 2. Legacy custom SF2 slot override (only when no Tone Studio category default is set).
/// 3. Built-in default preset for this category.
pub fn resolve_guitar_tone(tone: GuitarTone) -> Result<Arc<ResolvedTone>, String> {
    // 1. Category default preset configured in Tone Studio takes highest priority.
    let preferred_id = registry()
        .read()
        .ok()
        .and_then(|reg| reg.category_defaults[tone.slot()].clone());
    if let Some(id) = preferred_id
        && let Ok(resolved) = resolve_tone_key(&id)
    {
        return Ok(resolved);
    }
    // 2. Fallback to legacy custom SF2 slot override if present and unmigrated.
    if let Some(legacy_override) = super::legacy_override_as_resolved(tone)? {
        return Ok(legacy_override);
    }
    // 3. Built-in default preset for this category.
    let default_id = default_preset_id_for(tone);
    resolve_builtin_by_id(default_id)?
        .ok_or_else(|| format!("找不到内置默认音色：{default_id}"))
}

/// Resolves either a legacy category key (`steel`/`nylon`/`electric`/`overdrive`)
/// or any built-in/custom preset ID (`builtin:...` / `usr-...`), using bounded LRU
/// caching plus lazy on-demand resolution for custom presets.
pub fn resolve_tone_key(key: &str) -> Result<Arc<ResolvedTone>, String> {
    match key {
        "steel" => return resolve_guitar_tone(GuitarTone::Steel),
        "nylon" => return resolve_guitar_tone(GuitarTone::Nylon),
        "electric" => return resolve_guitar_tone(GuitarTone::Electric),
        "overdrive" => return resolve_guitar_tone(GuitarTone::Overdrive),
        _ => {}
    }
    if let Some(builtin) = resolve_builtin_by_id(key)? {
        return Ok(builtin);
    }
    for attempt in 0..2 {
        let (resolver, snap_epoch) = {
            let mut reg = registry().write().map_err(|_| "音色注册表暂不可用。")?;
            if let Some(hit) = reg.lru_get(key) {
                return Ok(hit);
            }
            (reg.resolver.clone(), reg.epoch_snapshot(key))
        };
        let Some(load) = resolver else {
            break;
        };
        let Some(resolved) = load(key)? else {
            break;
        };
        let mut stale = false;
        if let Ok(mut reg) = registry().write() {
            if reg.epoch_snapshot(key) == snap_epoch {
                reg.lru_put(key.to_string(), Arc::clone(&resolved));
                return Ok(resolved);
            }
            stale = true;
        }
        // Preset was modified or invalidated while loading off-lock: never write stale data
        // back into LRU (P1-3); retry once so even the racing caller observes the fresh version.
        if !stale || attempt == 1 {
            return Ok(resolved);
        }
    }
    Err(format!("找不到指定的吉他音色预设：{key}"))
}
