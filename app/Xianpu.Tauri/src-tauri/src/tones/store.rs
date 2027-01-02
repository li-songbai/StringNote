pub use super::assets::{DeleteAssetResult, ToneAssetKind, ToneAssetMeta};
use super::assets::LruCache;
pub use super::migrate::BuiltinIrInfo;
use super::migrate::{atomic_write, builtin_irs, migrate_legacy_xpsf2_slots, sanitize_name};
use serde::{Deserialize, Serialize};
use std::{
    collections::{HashMap, HashSet},
    fs,
    io::Read,
    path::{Path, PathBuf},
    sync::{Arc, Mutex},
};
use stringnote_audio::{
    GuitarTone, ImpulseResponse, ParsedNamModel, ResolvedTone, SoundFont, TonePresetSpec,
    build_resolved_tone, build_resolved_tone_uncalibrated, builtin_presets, default_preset_id_for,
    invalidate_resolved_preset, set_category_default_preset, set_custom_soundfont,
    set_tone_exists_fn, set_tone_resolver, unregister_preset,
};

const MAX_SF2_RAM_CACHE: usize = 2;
const MAX_IR_RAM_CACHE: usize = 8;
const MAX_NAM_RAM_CACHE: usize = 4;

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ToneCatalog {
    pub presets: Vec<TonePresetSpec>,
    pub assets: Vec<ToneAssetMeta>,
    pub category_defaults: HashMap<String, String>,
    pub read_only: bool,
    pub builtin_irs: Vec<BuiltinIrInfo>,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub(crate) struct ToneIndexFile {
    pub(crate) schema_version: u32,
    pub(crate) category_defaults: HashMap<String, String>,
    pub(crate) favorites: HashSet<String>,
    pub(crate) assets: Vec<ToneAssetMeta>,
    pub(crate) migrated_legacy_slots: bool,
}

pub(crate) struct ToneStoreInner {
    pub(crate) index: ToneIndexFile,
    pub(crate) custom_presets: HashMap<String, TonePresetSpec>,
    pub(crate) sf2_cache: LruCache<Arc<SoundFont>>,
    pub(crate) ir_cache: LruCache<Arc<ImpulseResponse>>,
    pub(crate) nam_cache: LruCache<ParsedNamModel>,
}

pub(crate) struct ToneStoreCore {
    pub(crate) root: PathBuf,
    pub(crate) read_only: bool,
    pub(crate) inner: Mutex<ToneStoreInner>,
}

#[derive(Clone)]
pub struct ToneStore {
    pub(crate) core: Arc<ToneStoreCore>,
}

pub(crate) fn read_file_limited(path: &Path, max: usize, label: &str) -> Result<Vec<u8>, String> {
    if !fs::symlink_metadata(path).map_err(|e| e.to_string())?.is_file() {
        return Err(format!("请选择有效的{label}文件。"));
    }
    let file = fs::File::open(path).map_err(|e| e.to_string())?;
    let mut bytes = Vec::new();
    file.take(max as u64 + 1).read_to_end(&mut bytes).map_err(|e| e.to_string())?;
    if bytes.len() > max {
        return Err(format!("{label}文件体积超出限制。"));
    }
    Ok(bytes)
}

impl ToneStore {
    pub fn load(library_dir: &Path, read_only: bool) -> Self {
        let root = library_dir.join("tones");
        let mut index: ToneIndexFile = fs::read(root.join("index.json"))
            .ok()
            .and_then(|bytes| serde_json::from_slice(&bytes).ok())
            .unwrap_or_else(|| ToneIndexFile { schema_version: 1, ..ToneIndexFile::default() });

        let mut custom_presets = HashMap::new();
        if let Ok(entries) = fs::read_dir(root.join("presets")) {
            for entry in entries.flatten() {
                let path = entry.path();
                if path.extension().is_some_and(|ext| ext == "json")
                    && let Ok(bytes) = fs::read(&path)
                    && let Ok(mut spec) = serde_json::from_slice::<TonePresetSpec>(&bytes)
                {
                    if Self::is_reserved_preset_id(&spec.id) {
                        continue;
                    }
                    spec.builtin = false;
                    let spec = spec.sanitized();
                    custom_presets.insert(spec.id.clone(), spec);
                }
            }
        }
        let builtins = builtin_presets();
        index.category_defaults.retain(|cat, preset_id| {
            matches!(cat.as_str(), "steel" | "nylon" | "electric" | "overdrive")
                && (builtins.iter().any(|b| b.id == *preset_id)
                    || custom_presets.contains_key(preset_id))
        });

        let store = Self {
            core: Arc::new(ToneStoreCore {
                root,
                read_only,
                inner: Mutex::new(ToneStoreInner {
                    index,
                    custom_presets,
                    sf2_cache: LruCache::new(MAX_SF2_RAM_CACHE),
                    ir_cache: LruCache::new(MAX_IR_RAM_CACHE),
                    nam_cache: LruCache::new(MAX_NAM_RAM_CACHE),
                }),
            }),
        };
        if !read_only {
            store.migrate_legacy_slots(library_dir);
        }
        // Startup only registers metadata + lazy Weak resolver (zero eager SF2/IR/NAM loads, T05).
        store.sync_audio_registry();
        store
    }

    pub(crate) fn is_reserved_preset_id(id: &str) -> bool {
        let trimmed = id.trim();
        trimmed.is_empty()
            || trimmed.starts_with("builtin:")
            || matches!(trimmed, "steel" | "nylon" | "electric" | "overdrive")
    }

    pub(crate) fn ensure_writable(&self) -> Result<(), String> {
        if self.core.read_only {
            return Err("当前为只读曲库，无法修改音色与资产。".into());
        }
        Ok(())
    }

    pub(crate) fn asset_path(&self, kind: ToneAssetKind, sha256: &str) -> PathBuf {
        let (sub, ext) = match kind {
            ToneAssetKind::Sf2 => ("sf2", "sf2"),
            ToneAssetKind::Ir => ("ir", "wav"),
            ToneAssetKind::Nam => ("nam", "nam"),
        };
        self.core.root.join("assets").join(sub).join(format!("{sha256}.{ext}"))
    }

    fn preset_path(&self, id: &str) -> PathBuf {
        let safe: String = id
            .chars()
            .map(|c| if c.is_ascii_alphanumeric() || matches!(c, '-' | '_') { c } else { '_' })
            .take(80)
            .collect();
        self.core.root.join("presets").join(format!("{safe}.json"))
    }

    pub(crate) fn save_index_locked(&self, index: &ToneIndexFile) -> Result<(), String> {
        let bytes = serde_json::to_vec_pretty(index).map_err(|e| e.to_string())?;
        atomic_write(&self.core.root.join("index.json"), &bytes)
    }

    fn migrate_legacy_slots(&self, library_dir: &Path) {
        let already = self
            .core
            .inner
            .lock()
            .map(|g| g.index.migrated_legacy_slots)
            .unwrap_or(true);
        if already {
            return;
        }
        let migrated_any = migrate_legacy_xpsf2_slots(self, library_dir);
        if let Ok(mut guard) = self.core.inner.lock() {
            guard.index.migrated_legacy_slots = true;
            if migrated_any || self.core.root.join("index.json").exists() {
                let _ = self.save_index_locked(&guard.index);
            }
        }
    }

    /// Synchronizes category defaults and installs a lazy `Weak<ToneStoreCore>` resolver into
    /// `stringnote-audio` so presets are resolved & calibrated on-demand within bounded LRU RAM.
    pub fn sync_audio_registry(&self) {
        let (defaults, migrated) = {
            let Ok(guard) = self.core.inner.lock() else { return };
            (guard.index.category_defaults.clone(), guard.index.migrated_legacy_slots)
        };
        let weak = Arc::downgrade(&self.core);
        let weak_exists = Arc::downgrade(&self.core);
        let _ = set_tone_resolver(Some(Arc::new(move |preset_id: &str| {
            let Some(core) = weak.upgrade() else {
                return Ok(None);
            };
            let store = ToneStore { core };
            let spec = {
                let guard = store.core.inner.lock().map_err(|e| e.to_string())?;
                guard.custom_presets.get(preset_id).cloned()
            };
            match spec {
                Some(spec) => store.resolve_preset_audio(&spec).map(Some),
                None => Ok(None),
            }
        })));
        let _ = set_tone_exists_fn(Some(Arc::new(move |preset_id: &str| {
            weak_exists
                .upgrade()
                .and_then(|core| core.inner.lock().ok().map(|g| g.custom_presets.contains_key(preset_id)))
                .unwrap_or(false)
        })));
        for (cat, tone) in [
            ("steel", GuitarTone::Steel),
            ("nylon", GuitarTone::Nylon),
            ("electric", GuitarTone::Electric),
            ("overdrive", GuitarTone::Overdrive),
        ] {
            // Once migrated to ToneStore, clear in-memory legacy OVERRIDES while keeping
            // original `soundfonts/*.tone` files on disk for rollback/recovery (T01).
            if migrated || defaults.contains_key(cat) {
                let _ = set_custom_soundfont(tone, None);
            }
            let _ = set_category_default_preset(tone, defaults.get(cat).cloned());
        }
    }

    pub fn catalog(&self) -> Result<ToneCatalog, String> {
        let guard = self.core.inner.lock().map_err(|e| e.to_string())?;
        let mut presets: Vec<TonePresetSpec> = builtin_presets()
            .into_iter()
            .map(|mut p| {
                p.favorite = guard.index.favorites.contains(&p.id);
                p
            })
            .collect();
        let mut custom: Vec<TonePresetSpec> = guard.custom_presets.values().cloned().collect();
        custom.sort_by(|a, b| a.name.cmp(&b.name));
        for p in &mut custom {
            p.favorite = guard.index.favorites.contains(&p.id);
        }
        presets.extend(custom);
        let mut category_defaults = HashMap::new();
        for (cat, tone) in [
            ("steel", GuitarTone::Steel),
            ("nylon", GuitarTone::Nylon),
            ("electric", GuitarTone::Electric),
            ("overdrive", GuitarTone::Overdrive),
        ] {
            let chosen = guard
                .index
                .category_defaults
                .get(cat)
                .cloned()
                .unwrap_or_else(|| default_preset_id_for(tone).into());
            category_defaults.insert(cat.into(), chosen);
        }
        Ok(ToneCatalog {
            presets,
            assets: guard.index.assets.clone(),
            category_defaults,
            read_only: self.core.read_only,
            builtin_irs: builtin_irs(),
        })
    }

    pub fn get_preset(&self, id: &str) -> Result<TonePresetSpec, String> {
        if let Some(builtin) = builtin_presets().into_iter().find(|p| p.id == id) {
            return Ok(builtin);
        }
        let guard = self.core.inner.lock().map_err(|e| e.to_string())?;
        guard
            .custom_presets
            .get(id)
            .cloned()
            .ok_or_else(|| format!("找不到音色预设：{id}"))
    }

    pub fn resolve_preset_audio(&self, spec: &TonePresetSpec) -> Result<Arc<ResolvedTone>, String> {
        let ext_sf2 = if spec.source.kind == "external" {
            self.load_sf2_asset(&spec.source.asset_id).ok()
        } else {
            None
        };
        let dsp_assets = self.resolve_dsp_assets(&spec.dsp);
        build_resolved_tone(spec, ext_sf2, dsp_assets)
    }

    pub fn resolve_preset_audio_uncalibrated(
        &self,
        spec: &TonePresetSpec,
    ) -> Result<Arc<ResolvedTone>, String> {
        let ext_sf2 = if spec.source.kind == "external" {
            self.load_sf2_asset(&spec.source.asset_id).ok()
        } else {
            None
        };
        let dsp_assets = self.resolve_dsp_assets(&spec.dsp);
        build_resolved_tone_uncalibrated(spec, ext_sf2, dsp_assets)
    }

    pub(crate) fn write_preset_locked(
        &self,
        guard: &mut ToneStoreInner,
        mut spec: TonePresetSpec,
    ) -> Result<TonePresetSpec, String> {
        spec.builtin = false;
        spec.name = sanitize_name(&spec.name, "自定义音色");
        spec.author = sanitize_name(&spec.author, "用户自定义");
        if !matches!(spec.category.as_str(), "steel" | "nylon" | "electric" | "overdrive") {
            spec.category = "steel".into();
        }
        let spec = spec.sanitized();
        let bytes = serde_json::to_vec_pretty(&spec).map_err(|e| e.to_string())?;
        atomic_write(&self.preset_path(&spec.id), &bytes)?;
        if spec.favorite {
            guard.index.favorites.insert(spec.id.clone());
        } else {
            guard.index.favorites.remove(&spec.id);
        }
        guard.custom_presets.insert(spec.id.clone(), spec.clone());
        self.save_index_locked(&guard.index)?;
        Ok(spec)
    }

    pub(crate) fn delete_preset_locked(
        &self,
        guard: &mut ToneStoreInner,
        preset_id: &str,
    ) -> Result<(), String> {
        guard.custom_presets.remove(preset_id);
        guard.index.favorites.remove(preset_id);
        guard.index.category_defaults.retain(|_, v| v != preset_id);
        self.save_index_locked(&guard.index)?;
        let _ = fs::remove_file(self.preset_path(preset_id));
        Ok(())
    }

    pub(crate) fn write_preset_unchecked(&self, spec: TonePresetSpec) -> Result<TonePresetSpec, String> {
        let saved = {
            let mut guard = self.core.inner.lock().map_err(|e| e.to_string())?;
            self.write_preset_locked(&mut guard, spec)?
        };
        // Invalidate cached audio for this preset so next playback resolves lazily within LRU cap.
        invalidate_resolved_preset(&saved.id)?;
        Ok(saved)
    }

    pub fn save_preset(&self, mut spec: TonePresetSpec) -> Result<TonePresetSpec, String> {
        self.ensure_writable()?;
        // Built-in presets, reserved category keys, and Settings-managed quick slots (`usr-slot-*`)
        // always fork into an independent user preset on save so quick-slot replace/reset can never
        // overwrite or delete the user's tuned Tone Studio preset (P1-4).
        if Self::is_reserved_preset_id(&spec.id) || spec.id.starts_with("usr-slot-") {
            if spec.id.starts_with("usr-slot-") && spec.author == "快捷音色槽" {
                spec.author = "用户自定义".into();
            }
            spec.id = format!("usr-{}", uuid::Uuid::new_v4().simple());
        }
        self.write_preset_unchecked(spec)
    }

    /// Internal helper used exclusively by Settings 4-slot SF2 quick replacement (`soundfont_slots`)
    /// to update its managed `usr-slot-<tone>` binding without colliding with user-saved presets.
    pub(crate) fn save_quick_slot_preset(&self, spec: TonePresetSpec) -> Result<TonePresetSpec, String> {
        self.ensure_writable()?;
        self.write_preset_unchecked(spec)
    }

    pub fn delete_preset(&self, preset_id: &str) -> Result<(), String> {
        self.ensure_writable()?;
        if preset_id.starts_with("builtin:") {
            return Err("内置精品预设不可删除。".into());
        }
        {
            let mut guard = self.core.inner.lock().map_err(|e| e.to_string())?;
            self.delete_preset_locked(&mut guard, preset_id)?;
        }
        unregister_preset(preset_id)?;
        Ok(())
    }

    pub fn toggle_favorite(&self, preset_id: &str, favorite: bool) -> Result<bool, String> {
        self.ensure_writable()?;
        let mut guard = self.core.inner.lock().map_err(|e| e.to_string())?;
        if favorite {
            guard.index.favorites.insert(preset_id.into());
        } else {
            guard.index.favorites.remove(preset_id);
        }
        if let Some(p) = guard.custom_presets.get_mut(preset_id) {
            p.favorite = favorite;
            let bytes = serde_json::to_vec_pretty(p).map_err(|e| e.to_string())?;
            atomic_write(&self.preset_path(preset_id), &bytes)?;
        }
        self.save_index_locked(&guard.index)?;
        Ok(favorite)
    }

    pub fn set_category_default(
        &self,
        category: &str,
        preset_id: Option<String>,
    ) -> Result<(), String> {
        self.ensure_writable()?;
        let tone = crate::backing::guitar_tone(category)?;
        {
            let mut guard = self.core.inner.lock().map_err(|e| e.to_string())?;
            if let Some(ref id) = preset_id {
                let exists = builtin_presets().iter().any(|p| p.id == *id)
                    || guard.custom_presets.contains_key(id);
                if !exists {
                    return Err(format!("找不到音色预设：{id}"));
                }
            }
            match &preset_id {
                Some(id) => {
                    guard.index.category_defaults.insert(category.into(), id.clone());
                }
                None => {
                    guard.index.category_defaults.remove(category);
                }
            }
            self.save_index_locked(&guard.index)?;
        }
        // Ensure any in-memory legacy slot override cannot shadow Tone Studio selection (T01).
        let _ = set_custom_soundfont(tone, None);
        set_category_default_preset(tone, preset_id)
    }

    #[cfg(test)]
    pub(crate) fn ram_cache_counts(&self) -> (usize, usize, usize) {
        let guard = self.core.inner.lock().unwrap();
        (guard.sf2_cache.len(), guard.ir_cache.len(), guard.nam_cache.len())
    }
}
