use super::store::{ToneStore, read_file_limited};
use ring::digest::{SHA256, digest};
use serde::Serialize;
use std::{
    fs,
    io::Write,
    path::Path,
    sync::atomic::{AtomicU64, Ordering},
    time::{SystemTime, UNIX_EPOCH},
};

static ATOMIC_TMP_SEQ: AtomicU64 = AtomicU64::new(0);
use stringnote_audio::{
    MAX_CUSTOM_SOUNDFONT_BYTES, PerformanceSpec, SourceTrait, ToneDspConfig, TonePresetSpec,
    ToneSourceRef,
};

const LEGACY_MAGIC: &[u8; 8] = b"XPSF2V1\n";

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BuiltinIrInfo {
    pub id: &'static str,
    pub name: &'static str,
    pub category: &'static str,
}

pub(crate) fn builtin_irs() -> Vec<BuiltinIrInfo> {
    vec![
        BuiltinIrInfo { id: "builtin:ir-dreadnought", name: "Dreadnought 温暖木琴体", category: "acoustic" },
        BuiltinIrInfo { id: "builtin:ir-om", name: "OM 清亮指弹琴体", category: "acoustic" },
        BuiltinIrInfo { id: "builtin:ir-us-1x12", name: "US 1x12 清音/布鲁斯箱体", category: "electric" },
        BuiltinIrInfo { id: "builtin:ir-uk-4x12", name: "UK 4x12 摇滚封闭箱体", category: "electric" },
    ]
}

pub(crate) fn sha256_hex(bytes: &[u8]) -> String {
    let d = digest(&SHA256, bytes);
    let mut out = String::with_capacity(64);
    for b in d.as_ref() {
        use std::fmt::Write as _;
        let _ = write!(&mut out, "{b:02x}");
    }
    out
}

pub(crate) fn unix_secs() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

pub(crate) fn atomic_write(path: &Path, bytes: &[u8]) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    let stamp = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let seq = ATOMIC_TMP_SEQ.fetch_add(1, Ordering::Relaxed);
    let tmp = path.with_extension(format!("tmp-{}-{stamp}-{seq}", std::process::id()));
    let write_res = (|| -> std::io::Result<()> {
        let mut f = fs::OpenOptions::new().write(true).create_new(true).open(&tmp)?;
        f.write_all(bytes)?;
        f.sync_all()
    })();
    if let Err(err) = write_res {
        let _ = fs::remove_file(&tmp);
        return Err(err.to_string());
    }
    if let Err(err) = fs::rename(&tmp, path) {
        let _ = fs::remove_file(&tmp);
        return Err(err.to_string());
    }
    Ok(())
}

pub(crate) fn sanitize_name(raw: &str, fallback: &str) -> String {
    let cleaned: String = raw
        .chars()
        .filter(|ch| !ch.is_control() && !matches!(ch, '/' | '\\'))
        .take(80)
        .collect();
    let trimmed = cleaned.trim();
    if trimmed.is_empty() { fallback.into() } else { trimmed.into() }
}

/// One-time read-only migration of legacy `XPSF2V1` custom slots without deleting originals.
pub(crate) fn migrate_legacy_xpsf2_slots(store: &ToneStore, library_dir: &Path) -> bool {
    let legacy_dir = library_dir.join("soundfonts");
    let slots = [
        ("steel", "原自定义木吉他", 25, SourceTrait::ProcessedExternal),
        ("nylon", "原自定义尼龙吉他", 24, SourceTrait::ProcessedExternal),
        ("electric", "原自定义电吉他清音", 27, SourceTrait::ProcessedExternal),
        ("overdrive", "原自定义电吉他过载", 29, SourceTrait::ProcessedExternal),
    ];
    let mut migrated_any = false;
    for (slot, label, program, source_trait) in slots {
        let path = legacy_dir.join(format!("{slot}.tone"));
        let Ok(bytes) = read_file_limited(&path, MAX_CUSTOM_SOUNDFONT_BYTES + 1024, "旧音色槽") else {
            continue;
        };
        let Some(fields) = bytes.strip_prefix(LEGACY_MAGIC) else { continue };
        let Some(sep) = fields.iter().take(1000).position(|&b| b == 0) else { continue };
        let Ok(name) = std::str::from_utf8(&fields[..sep]) else { continue };
        let sf2_bytes = &fields[sep + 1..];
        if let Ok(asset) = store.import_sf2_bytes(name, sf2_bytes) {
            let (bank, resolved_program) = store
                .load_sf2_asset(&asset.id)
                .and_then(|sf2| stringnote_audio::select_preset(&sf2, program))
                .unwrap_or((0, program));
            let preset_id = format!("usr-legacy-{slot}");
            let spec = TonePresetSpec {
                schema_version: 1,
                min_engine_version: "2.2.0".into(),
                id: preset_id.clone(),
                name: format!("{label} ({})", asset.name),
                author: "旧槽迁移".into(),
                category: slot.into(),
                favorite: false,
                builtin: false,
                source: ToneSourceRef {
                    kind: "external".into(),
                    asset_id: asset.id,
                    asset_sha256: Some(asset.sha256),
                    bank,
                    program: resolved_program,
                    source_trait,
                },
                performance: PerformanceSpec::classic(),
                dsp: ToneDspConfig { legacy_classic: true, ..ToneDspConfig::default() },
            };
            if store.save_preset(spec).is_ok() {
                let _ = store.set_category_default(slot, Some(preset_id));
                migrated_any = true;
            }
        }
    }
    migrated_any
}
