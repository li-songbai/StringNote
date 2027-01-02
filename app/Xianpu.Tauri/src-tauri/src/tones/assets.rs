use super::migrate::{atomic_write, sanitize_name, sha256_hex, unix_secs};
use super::store::{ToneStore, read_file_limited};
use serde::{Deserialize, Serialize};
use std::{fs, sync::Arc};
use stringnote_audio::{
    CustomSoundFont, ImpulseResponse, MAX_CUSTOM_SOUNDFONT_BYTES, MAX_IR_BYTES, MAX_NAM_BYTES,
    ParsedNamModel, SoundFont, ToneDspAssets, ToneDspConfig, TonePresetSpec, parse_nam_bytes,
    parse_wav_ir,
};

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ToneAssetKind {
    Sf2,
    Ir,
    Nam,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ToneAssetMeta {
    pub id: String,
    pub kind: ToneAssetKind,
    pub name: String,
    pub sha256: String,
    pub bytes: u64,
    pub created_at: u64,
    #[serde(default)]
    pub summary: String,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DeleteAssetResult {
    pub deleted: bool,
    pub affected_presets: Vec<String>,
}

pub(crate) struct LruCache<V> {
    cap: usize,
    entries: Vec<(String, V)>,
}

impl<V: Clone> LruCache<V> {
    pub(crate) fn new(cap: usize) -> Self {
        Self { cap, entries: Vec::new() }
    }
    pub(crate) fn get(&mut self, key: &str) -> Option<V> {
        let idx = self.entries.iter().position(|(k, _)| k == key)?;
        let item = self.entries.remove(idx);
        let val = item.1.clone();
        self.entries.push(item);
        Some(val)
    }
    pub(crate) fn put(&mut self, key: String, val: V) {
        self.entries.retain(|(k, _)| k != &key);
        self.entries.push((key, val));
        while self.entries.len() > self.cap {
            self.entries.remove(0);
        }
    }
    pub(crate) fn remove(&mut self, key: &str) {
        self.entries.retain(|(k, _)| k != key);
    }
    #[cfg(test)]
    pub(crate) fn len(&self) -> usize {
        self.entries.len()
    }
}

enum ParsedAssetPayload {
    Sf2(Arc<SoundFont>),
    Ir(Arc<ImpulseResponse>),
    Nam(ParsedNamModel),
}

fn rebind_preset_for_deleted_asset(preset: &mut TonePresetSpec, asset_id: &str) {
    if preset.source.asset_id == asset_id {
        let (fallback_id, fallback_prog) = match preset.category.as_str() {
            "nylon" => ("builtin:nylon", 24),
            "electric" | "overdrive" => ("builtin:electric", 0),
            _ => ("builtin:steel", 25),
        };
        preset.source.kind = "builtin".into();
        preset.source.asset_id = fallback_id.into();
        preset.source.asset_sha256 = None;
        preset.source.bank = 0;
        preset.source.program = fallback_prog;
    }
    if preset.dsp.cabinet_ir.asset_id.as_deref() == Some(asset_id) {
        preset.dsp.cabinet_ir.asset_id = None;
    }
    if preset.dsp.amp.nam_asset_id.as_deref() == Some(asset_id) {
        preset.dsp.amp.nam_asset_id = None;
        if preset.dsp.amp.mode == stringnote_audio::AmpMode::Nam {
            preset.dsp.amp.mode = stringnote_audio::AmpMode::Edge;
        }
    }
}

impl ToneStore {
    pub fn find_asset_by_sha(&self, kind: ToneAssetKind, sha: &str) -> Option<ToneAssetMeta> {
        self.core.inner
            .lock()
            .ok()?
            .index
            .assets
            .iter()
            .find(|a| a.kind == kind && a.sha256 == sha)
            .cloned()
    }

    pub fn get_asset_meta(&self, asset_id: &str) -> Option<ToneAssetMeta> {
        self.core.inner
            .lock()
            .ok()?
            .index
            .assets
            .iter()
            .find(|a| a.id == asset_id)
            .cloned()
    }

    pub fn load_sf2_asset(&self, asset_id: &str) -> Result<Arc<SoundFont>, String> {
        let meta = {
            let mut guard = self.core.inner.lock().map_err(|e| e.to_string())?;
            if let Some(hit) = guard.sf2_cache.get(asset_id) {
                return Ok(hit);
            }
            guard
                .index
                .assets
                .iter()
                .find(|a| a.id == asset_id && a.kind == ToneAssetKind::Sf2)
                .cloned()
                .ok_or_else(|| format!("找不到外挂 SF2 资产：{asset_id}"))?
        };
        let path = self.asset_path(ToneAssetKind::Sf2, &meta.sha256);
        let bytes = read_file_limited(&path, MAX_CUSTOM_SOUNDFONT_BYTES, "SF2")?;
        let parsed = CustomSoundFont::parse(&bytes)?;
        let sf2 = Arc::clone(parsed.as_soundfont());
        if let Ok(mut guard) = self.core.inner.lock()
            && guard.index.assets.iter().any(|a| a.id == asset_id && a.sha256 == meta.sha256)
        {
            guard.sf2_cache.put(asset_id.into(), Arc::clone(&sf2));
        }
        Ok(sf2)
    }

    pub fn load_ir_asset(&self, asset_id: &str) -> Result<Arc<ImpulseResponse>, String> {
        let meta = {
            let mut guard = self.core.inner.lock().map_err(|e| e.to_string())?;
            if let Some(hit) = guard.ir_cache.get(asset_id) {
                return Ok(hit);
            }
            guard
                .index
                .assets
                .iter()
                .find(|a| a.id == asset_id && a.kind == ToneAssetKind::Ir)
                .cloned()
                .ok_or_else(|| format!("找不到外挂 IR 资产：{asset_id}"))?
        };
        let bytes =
            read_file_limited(&self.asset_path(ToneAssetKind::Ir, &meta.sha256), MAX_IR_BYTES, "IR")?;
        let ir = parse_wav_ir(&bytes)?;
        if let Ok(mut guard) = self.core.inner.lock()
            && guard.index.assets.iter().any(|a| a.id == asset_id && a.sha256 == meta.sha256)
        {
            guard.ir_cache.put(asset_id.into(), Arc::clone(&ir));
        }
        Ok(ir)
    }

    pub fn load_nam_asset(&self, asset_id: &str) -> Result<ParsedNamModel, String> {
        let meta = {
            let mut guard = self.core.inner.lock().map_err(|e| e.to_string())?;
            if let Some(hit) = guard.nam_cache.get(asset_id) {
                return Ok(hit);
            }
            guard
                .index
                .assets
                .iter()
                .find(|a| a.id == asset_id && a.kind == ToneAssetKind::Nam)
                .cloned()
                .ok_or_else(|| format!("找不到外挂 NAM 模型：{asset_id}"))?
        };
        let bytes = read_file_limited(
            &self.asset_path(ToneAssetKind::Nam, &meta.sha256),
            MAX_NAM_BYTES,
            "NAM",
        )?;
        let (nam, _) = parse_nam_bytes(&bytes)?;
        if let Ok(mut guard) = self.core.inner.lock()
            && guard.index.assets.iter().any(|a| a.id == asset_id && a.sha256 == meta.sha256)
        {
            guard.nam_cache.put(asset_id.into(), nam.clone());
        }
        Ok(nam)
    }

    pub fn resolve_dsp_assets(&self, dsp: &ToneDspConfig) -> ToneDspAssets {
        let ir = dsp
            .cabinet_ir
            .asset_id
            .as_deref()
            .filter(|id| !id.starts_with("builtin:"))
            .and_then(|id| self.load_ir_asset(id).ok());
        let nam = dsp
            .amp
            .nam_asset_id
            .as_deref()
            .and_then(|id| self.load_nam_asset(id).ok());
        ToneDspAssets { ir, nam }
    }

    pub fn import_sf2_bytes(&self, filename: &str, bytes: &[u8]) -> Result<ToneAssetMeta, String> {
        self.ensure_writable()?;
        let parsed = CustomSoundFont::parse(bytes)?;
        let sf2 = Arc::clone(parsed.as_soundfont());
        let presets = stringnote_audio::inspect_soundfont(&sf2);
        let summary = format!("{} 个预设", presets.len());
        self.store_dedup_asset(ToneAssetKind::Sf2, filename, bytes, summary, ParsedAssetPayload::Sf2(sf2))
    }

    pub fn import_ir_bytes(&self, filename: &str, bytes: &[u8]) -> Result<ToneAssetMeta, String> {
        self.ensure_writable()?;
        let ir = parse_wav_ir(bytes)?;
        let summary = format!("{:.1} ms · 48 kHz", ir.duration_ms());
        self.store_dedup_asset(ToneAssetKind::Ir, filename, bytes, summary, ParsedAssetPayload::Ir(ir))
    }

    pub fn import_nam_bytes(&self, filename: &str, bytes: &[u8]) -> Result<ToneAssetMeta, String> {
        self.ensure_writable()?;
        let (nam, meta) = parse_nam_bytes(bytes)?;
        let summary = match meta.sample_rate {
            Some(sr) => format!("{} · {} Hz", meta.architecture, sr),
            None => meta.architecture,
        };
        self.store_dedup_asset(ToneAssetKind::Nam, filename, bytes, summary, ParsedAssetPayload::Nam(nam))
    }

    fn store_dedup_asset(
        &self,
        kind: ToneAssetKind,
        filename: &str,
        bytes: &[u8],
        summary: String,
        payload: ParsedAssetPayload,
    ) -> Result<ToneAssetMeta, String> {
        let sha = sha256_hex(bytes);
        let prefix = match kind {
            ToneAssetKind::Sf2 => "sf2",
            ToneAssetKind::Ir => "ir",
            ToneAssetKind::Nam => "nam",
        };
        let id = format!("asset:{prefix}:{}", &sha[..16]);
        let target_path = self.asset_path(kind, &sha);
        let mut guard = self.core.inner.lock().map_err(|e| e.to_string())?;
        if let Some(existing) = guard.index.assets.iter().find(|a| a.id == id).cloned() {
            if !target_path.exists() {
                atomic_write(&target_path, bytes)?;
            }
            return Ok(existing);
        }
        if !target_path.exists() {
            atomic_write(&target_path, bytes)?;
        }
        let meta = ToneAssetMeta {
            id: id.clone(),
            kind,
            name: sanitize_name(filename, "未命名资产"),
            sha256: sha,
            bytes: bytes.len() as u64,
            created_at: unix_secs(),
            summary,
        };
        guard.index.assets.push(meta.clone());
        match payload {
            ParsedAssetPayload::Sf2(f) => guard.sf2_cache.put(id, f),
            ParsedAssetPayload::Ir(i) => guard.ir_cache.put(id, i),
            ParsedAssetPayload::Nam(n) => guard.nam_cache.put(id, n),
        }
        self.save_index_locked(&guard.index)?;
        Ok(meta)
    }

    pub fn delete_asset(
        &self,
        asset_id: &str,
        rebind_to_builtin: bool,
    ) -> Result<DeleteAssetResult, String> {
        self.ensure_writable()?;
        let (names, deleted_ids, rebound_ids) = {
            let mut guard = self.core.inner.lock().map_err(|e| e.to_string())?;
            let meta = guard
                .index
                .assets
                .iter()
                .find(|a| a.id == asset_id)
                .cloned()
                .ok_or("找不到该音色资产。")?;
            let affected: Vec<TonePresetSpec> = guard
                .custom_presets
                .values()
                .filter(|p| {
                    p.source.asset_id == asset_id
                        || p.dsp.cabinet_ir.asset_id.as_deref() == Some(asset_id)
                        || p.dsp.amp.nam_asset_id.as_deref() == Some(asset_id)
                })
                .cloned()
                .collect();
            let names: Vec<String> = affected.iter().map(|p| p.name.clone()).collect();
            if !affected.is_empty() && !rebind_to_builtin {
                return Ok(DeleteAssetResult { deleted: false, affected_presets: names });
            }
            let mut deleted_ids = Vec::new();
            let mut rebound_ids = Vec::new();
            for mut preset in affected {
                if preset.id.starts_with("usr-slot-") && preset.source.asset_id == asset_id {
                    self.delete_preset_locked(&mut guard, &preset.id)?;
                    deleted_ids.push(preset.id);
                } else {
                    rebind_preset_for_deleted_asset(&mut preset, asset_id);
                    let saved = self.write_preset_locked(&mut guard, preset)?;
                    rebound_ids.push(saved.id);
                }
            }
            guard.index.assets.retain(|a| a.id != asset_id);
            guard.sf2_cache.remove(asset_id);
            guard.ir_cache.remove(asset_id);
            guard.nam_cache.remove(asset_id);
            self.save_index_locked(&guard.index)?;
            let _ = fs::remove_file(self.asset_path(meta.kind, &meta.sha256));
            (names, deleted_ids, rebound_ids)
        };
        for id in deleted_ids {
            let _ = stringnote_audio::unregister_preset(&id);
        }
        for id in rebound_ids {
            let _ = stringnote_audio::invalidate_resolved_preset(&id);
        }
        Ok(DeleteAssetResult { deleted: true, affected_presets: names })
    }
}
