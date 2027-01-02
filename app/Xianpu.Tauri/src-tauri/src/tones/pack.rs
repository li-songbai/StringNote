use super::migrate::sanitize_name;
use super::store::{ToneAssetKind, ToneStore, read_file_limited};
use serde::{Deserialize, Serialize};
use std::io::{Cursor, Read, Write};
use stringnote_audio::{
    AmpMode, CustomSoundFont, MAX_CUSTOM_SOUNDFONT_BYTES, MAX_IR_BYTES, MAX_NAM_BYTES,
    TonePresetSpec, parse_nam_bytes, parse_wav_ir,
};
use zip::{CompressionMethod, ZipArchive, ZipWriter, write::SimpleFileOptions};

pub const MAX_RECIPE_BYTES: usize = 256 * 1024;
pub const MAX_TONE_PACK_BYTES: usize = 68 * 1024 * 1024;
const MAX_TONE_PACK_UNPACKED: u64 = 72 * 1024 * 1024;
const MAX_TONE_PACK_ENTRIES: usize = 16;

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TonePackManifest {
    pub schema_version: u32,
    pub min_engine_version: String,
    pub name: String,
    pub author: String,
    pub includes_sf2: bool,
    pub includes_ir: bool,
    pub includes_nam: bool,
    #[serde(default)]
    pub sf2_name: Option<String>,
    #[serde(default)]
    pub ir_name: Option<String>,
    #[serde(default)]
    pub nam_name: Option<String>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ToneImportOutcome {
    pub preset: TonePresetSpec,
    pub warnings: Vec<String>,
}

pub fn export_recipe_spec(spec: &TonePresetSpec) -> Result<String, String> {
    let mut preset = spec.clone().sanitized();
    preset.builtin = false;
    preset.schema_version = 1;
    preset.min_engine_version = "2.2.0".into();
    let json = serde_json::to_string_pretty(&preset).map_err(|e| e.to_string())?;
    if json.len() > MAX_RECIPE_BYTES {
        return Err("音色配方文本超过 256 KiB 导入上限。".into());
    }
    Ok(json)
}

pub fn export_recipe_json(store: &ToneStore, preset_id: &str) -> Result<String, String> {
    let preset = store.get_preset(preset_id)?;
    export_recipe_spec(&preset)
}

fn finalize_imported_preset(
    store: &ToneStore,
    mut spec: TonePresetSpec,
) -> Result<ToneImportOutcome, String> {
    if spec.schema_version > 1 {
        return Err("该音色配方需要更新版本的弦笺才能导入。".into());
    }
    spec.id = format!("usr-{}", uuid::Uuid::new_v4().simple());
    spec.builtin = false;
    spec.author = sanitize_name(&spec.author, "导入音色");
    let mut warnings = Vec::new();

    if !matches!(spec.category.as_str(), "steel" | "nylon" | "electric" | "overdrive") {
        warnings.push("配方中的吉他分类未识别，已归类到民谣木吉他。".into());
        spec.category = "steel".into();
    }
    let fallback_builtin = match spec.category.as_str() {
        "nylon" => ("builtin:nylon", 24),
        "electric" | "overdrive" => ("builtin:electric", 0),
        _ => ("builtin:steel", 25),
    };
    if !matches!(spec.source.kind.as_str(), "builtin" | "external") {
        warnings.push("配方中的音源类型无效，已回退到同类内置音源。".into());
        spec.source.kind = "builtin".into();
        spec.source.asset_id = fallback_builtin.0.into();
        spec.source.asset_sha256 = None;
        spec.source.bank = 0;
        spec.source.program = fallback_builtin.1;
    }

    if spec.source.kind == "external" {
        let matched = spec
            .source
            .asset_sha256
            .as_deref()
            .and_then(|sha| store.find_asset_by_sha(ToneAssetKind::Sf2, sha))
            .or_else(|| {
                store
                    .get_asset_meta(&spec.source.asset_id)
                    .filter(|m| m.kind == ToneAssetKind::Sf2)
            });
        if let Some(asset) = matched {
            spec.source.asset_id = asset.id;
            spec.source.asset_sha256 = Some(asset.sha256);
        } else {
            warnings.push("本机缺少该配方引用的外挂 .sf2 音源，已临时回退到同类内置音源（可在音源页重新绑定）。".into());
            spec.source.kind = "builtin".into();
            spec.source.asset_id = fallback_builtin.0.into();
            spec.source.asset_sha256 = None;
            spec.source.bank = 0;
            spec.source.program = fallback_builtin.1;
        }
    }
    if let Some(ir_id) = spec.dsp.cabinet_ir.asset_id.clone()
        && !ir_id.starts_with("builtin:")
        && !store
            .get_asset_meta(&ir_id)
            .is_some_and(|m| m.kind == ToneAssetKind::Ir)
    {
        warnings.push("本机缺少配方引用的外挂箱体 IR，已暂时关闭该 IR。".into());
        spec.dsp.cabinet_ir.asset_id = None;
    }
    if let Some(nam_id) = spec.dsp.amp.nam_asset_id.clone()
        && !store
            .get_asset_meta(&nam_id)
            .is_some_and(|m| m.kind == ToneAssetKind::Nam)
    {
        warnings.push("本机缺少配方引用的 .nam 音箱模型，已临时回退为内置电子管微过载。".into());
        spec.dsp.amp.nam_asset_id = None;
        if spec.dsp.amp.mode == AmpMode::Nam {
            spec.dsp.amp.mode = AmpMode::Edge;
        }
    }
    if spec.dsp.amp.mode == AmpMode::Nam && spec.dsp.amp.nam_asset_id.is_none() {
        warnings.push("配方选择了 NAM 音箱模式但未绑定模型，已回退为内置电子管微过载。".into());
        spec.dsp.amp.mode = AmpMode::Edge;
    }

    let saved = store.save_preset(spec)?;
    Ok(ToneImportOutcome { preset: saved, warnings })
}

pub fn import_recipe_bytes(store: &ToneStore, bytes: &[u8]) -> Result<ToneImportOutcome, String> {
    store.ensure_writable()?;
    if bytes.is_empty() || bytes.len() > MAX_RECIPE_BYTES {
        return Err("请选择 256 KiB 以内的有效 .xianpu-tone.json 音色配方文件。".into());
    }
    let spec: TonePresetSpec = serde_json::from_slice(bytes)
        .map_err(|e| format!("音色配方格式无效：{e}"))?;
    finalize_imported_preset(store, spec)
}

pub fn export_pack_bytes(
    store: &ToneStore,
    preset_id: &str,
    include_external_assets: bool,
) -> Result<Vec<u8>, String> {
    let preset = store.get_preset(preset_id)?;
    export_pack_spec(store, &preset, include_external_assets)
}

pub fn export_pack_spec(
    store: &ToneStore,
    spec: &TonePresetSpec,
    include_external_assets: bool,
) -> Result<Vec<u8>, String> {
    let mut preset = spec.clone().sanitized();
    preset.builtin = false;
    preset.schema_version = 1;
    preset.min_engine_version = "2.2.0".into();

    let mut sf2_entry: Option<(String, Vec<u8>)> = None;
    let mut ir_entry: Option<(String, Vec<u8>)> = None;
    let mut nam_entry: Option<(String, Vec<u8>)> = None;

    if include_external_assets {
        if preset.source.kind == "external"
            && let Some(meta) = store.get_asset_meta(&preset.source.asset_id)
            && meta.kind == ToneAssetKind::Sf2
        {
            let bytes = read_file_limited(&store.asset_path(ToneAssetKind::Sf2, &meta.sha256), MAX_CUSTOM_SOUNDFONT_BYTES, "SF2")?;
            sf2_entry = Some((meta.name, bytes));
        }
        if let Some(ir_id) = preset.dsp.cabinet_ir.asset_id.as_deref()
            && !ir_id.starts_with("builtin:")
            && let Some(meta) = store.get_asset_meta(ir_id)
            && meta.kind == ToneAssetKind::Ir
        {
            let bytes = read_file_limited(&store.asset_path(ToneAssetKind::Ir, &meta.sha256), MAX_IR_BYTES, "IR")?;
            ir_entry = Some((meta.name, bytes));
        }
        if let Some(nam_id) = preset.dsp.amp.nam_asset_id.as_deref()
            && let Some(meta) = store.get_asset_meta(nam_id)
            && meta.kind == ToneAssetKind::Nam
        {
            let bytes = read_file_limited(&store.asset_path(ToneAssetKind::Nam, &meta.sha256), MAX_NAM_BYTES, "NAM")?;
            nam_entry = Some((meta.name, bytes));
        }
    }

    let manifest = TonePackManifest {
        schema_version: 1,
        min_engine_version: "2.2.0".into(),
        name: preset.name.clone(),
        author: preset.author.clone(),
        includes_sf2: sf2_entry.is_some(),
        includes_ir: ir_entry.is_some(),
        includes_nam: nam_entry.is_some(),
        sf2_name: sf2_entry.as_ref().map(|(n, _)| n.clone()),
        ir_name: ir_entry.as_ref().map(|(n, _)| n.clone()),
        nam_name: nam_entry.as_ref().map(|(n, _)| n.clone()),
    };

    let manifest_bytes = serde_json::to_vec_pretty(&manifest).map_err(|e| e.to_string())?;
    let preset_bytes = serde_json::to_vec_pretty(&preset).map_err(|e| e.to_string())?;
    if manifest_bytes.len() > MAX_RECIPE_BYTES || preset_bytes.len() > MAX_RECIPE_BYTES {
        return Err("音色包元数据超出 256 KiB 导入上限。".into());
    }
    // Enforce importer unpacked size limit before building archive (T11).
    let total_unpacked = manifest_bytes.len() as u64
        + preset_bytes.len() as u64
        + sf2_entry.as_ref().map_or(0, |(_, b)| b.len() as u64)
        + ir_entry.as_ref().map_or(0, |(_, b)| b.len() as u64)
        + nam_entry.as_ref().map_or(0, |(_, b)| b.len() as u64);
    if total_unpacked > MAX_TONE_PACK_UNPACKED {
        return Err(
            "音色包展开后总体积超出 72 MiB 导入上限，请取消勾选附带外挂资产或更换更小的采样文件。"
                .into(),
        );
    }

    let mut out = Cursor::new(Vec::new());
    {
        let mut zip = ZipWriter::new(&mut out);
        let opts = SimpleFileOptions::default().compression_method(CompressionMethod::Deflated);
        zip.start_file("manifest.json", opts).map_err(|e| e.to_string())?;
        zip.write_all(&manifest_bytes).map_err(|e| e.to_string())?;
        zip.start_file("preset.json", opts).map_err(|e| e.to_string())?;
        zip.write_all(&preset_bytes).map_err(|e| e.to_string())?;
        if let Some((_, bytes)) = sf2_entry {
            zip.start_file("assets/bank.sf2", opts).map_err(|e| e.to_string())?;
            zip.write_all(&bytes).map_err(|e| e.to_string())?;
        }
        if let Some((_, bytes)) = ir_entry {
            zip.start_file("assets/cabinet.wav", opts).map_err(|e| e.to_string())?;
            zip.write_all(&bytes).map_err(|e| e.to_string())?;
        }
        if let Some((_, bytes)) = nam_entry {
            zip.start_file("assets/amp.nam", opts).map_err(|e| e.to_string())?;
            zip.write_all(&bytes).map_err(|e| e.to_string())?;
        }
        zip.finish().map_err(|e| e.to_string())?;
    }
    let archive_bytes = out.into_inner();
    if archive_bytes.len() > MAX_TONE_PACK_BYTES {
        return Err(
            "导出的音色包压缩体积超过 68 MiB 导入上限，无法跨设备导入，请取消勾选附带外挂资产或更换更小的采样文件。"
                .into(),
        );
    }
    Ok(archive_bytes)
}

fn normalize_safe_entry_name(raw: &str) -> Option<String> {
    let normalized = raw.replace('\\', "/");
    let trimmed = normalized.trim_end_matches('/');
    if trimmed.is_empty()
        || normalized.starts_with('/')
        || trimmed.contains(':')
        || trimmed.ends_with(".zip")
        || trimmed.split('/').any(|part| part.is_empty() || part == "." || part == "..")
    {
        return None;
    }
    Some(normalized)
}

enum ZipReadError {
    TooLarge,
    Io(String),
}

fn read_zip_entry_limited<R: Read>(entry: &mut R, limit: usize) -> Result<Vec<u8>, ZipReadError> {
    let mut buf = Vec::new();
    entry
        .take(limit as u64 + 1)
        .read_to_end(&mut buf)
        .map_err(|e| ZipReadError::Io(e.to_string()))?;
    if buf.len() > limit {
        return Err(ZipReadError::TooLarge);
    }
    Ok(buf)
}

pub fn import_pack_bytes(store: &ToneStore, bytes: &[u8]) -> Result<ToneImportOutcome, String> {
    store.ensure_writable()?;
    if bytes.is_empty() || bytes.len() > MAX_TONE_PACK_BYTES {
        return Err("请选择 68 MiB 以内的有效 .xianpu-tone.zip 音色包。".into());
    }
    let mut archive = ZipArchive::new(Cursor::new(bytes))
        .map_err(|e| format!("无法打开音色压缩包：{e}"))?;
    if archive.is_empty() || archive.len() > MAX_TONE_PACK_ENTRIES {
        return Err("音色包条目数量异常（最多允许 16 个文件）。".into());
    }

    let mut total_unpacked = 0u64;
    let mut manifest_bytes = None;
    let mut preset_bytes = None;
    let mut sf2_bytes = None;
    let mut ir_bytes = None;
    let mut nam_bytes = None;

    for i in 0..archive.len() {
        let mut entry = archive.by_index(i).map_err(|e| e.to_string())?;
        let raw_name = entry
            .name()
            .map_err(|_| "音色包包含无法解码的文件名。".to_string())?
            .into_owned();
        let Some(name) = normalize_safe_entry_name(&raw_name) else {
            return Err("音色包包含不安全的路径或链接，已拒绝导入。".into());
        };
        if entry.is_symlink() {
            return Err("音色包包含不安全的路径或链接，已拒绝导入。".into());
        }
        if entry.is_dir() {
            continue;
        }
        let (slot, limit): (&mut Option<Vec<u8>>, usize) = match name.as_str() {
            "manifest.json" => (&mut manifest_bytes, MAX_RECIPE_BYTES),
            "preset.json" => (&mut preset_bytes, MAX_RECIPE_BYTES),
            "assets/bank.sf2" => (&mut sf2_bytes, MAX_CUSTOM_SOUNDFONT_BYTES),
            "assets/cabinet.wav" => (&mut ir_bytes, MAX_IR_BYTES),
            "assets/amp.nam" => (&mut nam_bytes, MAX_NAM_BYTES),
            _ => return Err(format!("音色包包含未声明的条目：{name}")),
        };
        if slot.is_some() {
            return Err(format!("音色包包含重复条目：{name}"));
        }
        // Enforce total unpacked budget on actual decompressed bytes, never trusting ZIP header size (C2).
        let remaining = MAX_TONE_PACK_UNPACKED.saturating_sub(total_unpacked);
        let effective_limit = (limit as u64).min(remaining) as usize;
        let data = read_zip_entry_limited(&mut entry, effective_limit).map_err(|err| match err {
            ZipReadError::Io(e) => format!("音色包条目 {name} 解压失败：{e}"),
            ZipReadError::TooLarge => {
                if remaining < limit as u64 {
                    "音色包展开后体积超过 72 MiB 上限。".to_string()
                } else {
                    "音色包内条目体积超过安全上限。".to_string()
                }
            }
        })?;
        total_unpacked = total_unpacked.saturating_add(data.len() as u64);
        if total_unpacked > MAX_TONE_PACK_UNPACKED {
            return Err("音色包展开后体积超过 72 MiB 上限。".into());
        }
        *slot = Some(data);
    }

    let manifest: TonePackManifest = serde_json::from_slice(
        manifest_bytes.as_deref().ok_or("音色包缺少 manifest.json 清单。")?,
    )
    .map_err(|e| format!("音色包清单无效：{e}"))?;
    if manifest.schema_version > 1 {
        return Err("该音色包需要更新版本的弦笺才能导入。".into());
    }
    let mut spec: TonePresetSpec = serde_json::from_slice(
        preset_bytes.as_deref().ok_or("音色包缺少 preset.json 参数文件。")?,
    )
    .map_err(|e| format!("音色包预设无效：{e}"))?;
    if spec.schema_version > 1 {
        return Err("该音色包需要更新版本的弦笺才能导入。".into());
    }
    if manifest.includes_sf2 != sf2_bytes.is_some() {
        return Err("音色包清单与包内 assets/bank.sf2 声明不一致。".into());
    }
    if manifest.includes_ir != ir_bytes.is_some() {
        return Err("音色包清单与包内 assets/cabinet.wav 声明不一致。".into());
    }
    if manifest.includes_nam != nam_bytes.is_some() {
        return Err("音色包清单与包内 assets/amp.nam 声明不一致。".into());
    }

    // Atomic pre-validation: validate every binary asset in memory BEFORE persisting anything
    // to disk or index so corrupt archives never leave orphan assets behind (C2).
    if let Some(bytes) = sf2_bytes.as_deref() {
        CustomSoundFont::parse(bytes)?;
    }
    if let Some(bytes) = ir_bytes.as_deref() {
        parse_wav_ir(bytes)?;
    }
    if let Some(bytes) = nam_bytes.as_deref() {
        parse_nam_bytes(bytes)?;
    }

    if let Some(bytes) = sf2_bytes {
        let name = manifest.sf2_name.as_deref().unwrap_or("imported.sf2");
        let asset = store.import_sf2_bytes(name, &bytes)?;
        spec.source.kind = "external".into();
        spec.source.asset_id = asset.id;
        spec.source.asset_sha256 = Some(asset.sha256);
    }
    if let Some(bytes) = ir_bytes {
        let name = manifest.ir_name.as_deref().unwrap_or("cabinet.wav");
        let asset = store.import_ir_bytes(name, &bytes)?;
        spec.dsp.cabinet_ir.asset_id = Some(asset.id);
    }
    if let Some(bytes) = nam_bytes {
        let name = manifest.nam_name.as_deref().unwrap_or("amp.nam");
        let asset = store.import_nam_bytes(name, &bytes)?;
        spec.dsp.amp.nam_asset_id = Some(asset.id);
    }

    finalize_imported_preset(store, spec)
}
