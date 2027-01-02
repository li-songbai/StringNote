use crate::{
    backing::guitar_tone,
    tones::{ToneStore, store::ToneAssetKind},
};
use serde::Serialize;
use std::{
    fs,
    io::Read,
    path::{Path, PathBuf},
    sync::Mutex,
};
use stringnote_audio::{
    CustomSoundFont, MAX_CUSTOM_SOUNDFONT_BYTES, SourceTrait, default_preset_id_for,
    select_preset, set_custom_soundfont,
};
use tauri::{State, ipc::Request};

const TONES: [&str; 4] = ["steel", "nylon", "electric", "overdrive"];
const MAGIC: &[u8; 8] = b"XPSF2V1\n";

#[derive(Clone, Default, Serialize)]
pub struct ToneSource {
    pub(crate) source: Option<String>,
    pub(crate) problem: Option<String>,
}

pub struct SoundFontSlots {
    directory: PathBuf,
    read_only: bool,
    legacy_slots: Mutex<[ToneSource; 4]>,
}

fn read_limited(path: &Path, max: usize) -> Result<Vec<u8>, String> {
    if !fs::symlink_metadata(path).map_err(|error| error.to_string())?.is_file() {
        return Err("请选择有效的音色文件。".into());
    }
    let file = fs::File::open(path).map_err(|error| error.to_string())?;
    let mut bytes = Vec::new();
    file.take(max as u64 + 1).read_to_end(&mut bytes).map_err(|error| error.to_string())?;
    if bytes.len() > max { return Err("SoundFont 文件超过 64 MiB。".into()); }
    Ok(bytes)
}

fn read_slot(path: &Path) -> Result<(ToneSource, CustomSoundFont), String> {
    let bytes = read_limited(path, MAX_CUSTOM_SOUNDFONT_BYTES + 1024)?;
    let fields = bytes.strip_prefix(MAGIC).ok_or("音色槽文件格式无效。")?;
    let separator = fields.iter().take(1000).position(|&byte| byte == 0).ok_or("音色槽缺少音色名称。")?;
    let source = std::str::from_utf8(&fields[..separator]).map_err(|_| "音色名称无效。")?;
    if source.is_empty() || source.chars().any(char::is_control) { return Err("音色名称无效。".into()); }
    let font = CustomSoundFont::parse(&fields[separator + 1..])?;
    Ok((ToneSource { source: Some(source.into()), problem: None }, font))
}

fn slot_path(directory: &Path, tone: &str) -> PathBuf { directory.join(format!("{tone}.tone")) }

fn slot_index(tone: &str) -> Result<usize, String> {
    TONES.iter().position(|&item| item == tone).ok_or_else(|| "找不到该吉他音色槽。".into())
}

fn slot_label_and_program(tone: &str) -> (&'static str, i32) {
    match tone {
        "nylon" => ("快捷尼龙", 24),
        "electric" => ("快捷电清音", 27),
        "overdrive" => ("快捷过载", 29),
        _ => ("快捷木吉他", 25),
    }
}

impl SoundFontSlots {
    pub fn load(library_dir: &Path, read_only: bool) -> Self {
        let directory = library_dir.join("soundfonts");
        let enabled = !fs::read(directory.join("tone-shaping")).is_ok_and(|bytes| bytes == b"0");
        stringnote_audio::set_studio_tone(enabled);
        // Only activate legacy OVERRIDES directly on read-only unmigrated libraries; writable
        // libraries are unified under `ToneStore` (which migrates `soundfonts/*.tone` read-only).
        let unmigrated_read_only = read_only && !library_dir.join("tones").join("index.json").exists();
        let legacy_slots = std::array::from_fn(|index| {
            if !unmigrated_read_only {
                return ToneSource::default();
            }
            let tone = TONES[index];
            let path = slot_path(&directory, tone);
            if !path.exists() {
                return ToneSource::default();
            }
            match read_slot(&path) {
                Ok((info, font)) => match guitar_tone(tone).and_then(|t| set_custom_soundfont(t, Some(font))) {
                    Ok(()) => info,
                    Err(problem) => ToneSource { source: info.source, problem: Some(problem) },
                },
                Err(problem) => ToneSource { source: None, problem: Some(problem) },
            }
        });
        Self { directory, read_only, legacy_slots: Mutex::new(legacy_slots) }
    }

    fn ensure_writable(&self) -> Result<(), String> {
        if self.read_only { return Err("当前是只读旧曲库副本，未修改音色。".into()); }
        Ok(())
    }
}

#[tauri::command]
pub fn studio_tone_status() -> bool { stringnote_audio::studio_tone() }

#[tauri::command(async)]
pub fn set_studio_tone(state: State<'_, SoundFontSlots>, enabled: bool) -> Result<bool, String> {
    state.ensure_writable()?;
    let _guard = state.legacy_slots.lock().map_err(|error| error.to_string())?;
    fs::create_dir_all(&state.directory).map_err(|error| error.to_string())?;
    fs::write(state.directory.join("tone-shaping"), if enabled { b"1" } else { b"0" })
        .map_err(|error| error.to_string())?;
    stringnote_audio::set_studio_tone(enabled);
    Ok(enabled)
}

pub(crate) fn quick_slot_sources(
    store: &ToneStore,
    legacy: &[ToneSource; 4],
) -> Result<[ToneSource; 4], String> {
    let catalog = store.catalog()?;
    Ok(std::array::from_fn(|index| {
        let tone = TONES[index];
        let active_id = catalog.category_defaults.get(tone);
        let active_preset = active_id.and_then(|id| catalog.presets.iter().find(|p| &p.id == id));
        if let Some(preset) = active_preset
            && preset.source.kind == "external"
        {
            if let Some(asset) = catalog
                .assets
                .iter()
                .find(|a| a.id == preset.source.asset_id && a.kind == ToneAssetKind::Sf2)
            {
                return ToneSource { source: Some(asset.name.clone()), problem: None };
            }
            return ToneSource {
                source: Some(preset.name.clone()),
                problem: Some("该预设引用的外挂 .sf2 资产已丢失，已临时回退内置音源。".into()),
            };
        }
        legacy[index].clone()
    }))
}

#[tauri::command]
pub fn soundfont_sources(
    state: State<'_, SoundFontSlots>,
    store: State<'_, ToneStore>,
) -> Result<[ToneSource; 4], String> {
    let legacy = state
        .legacy_slots
        .lock()
        .map(|items| items.clone())
        .map_err(|error| error.to_string())?;
    quick_slot_sources(&store, &legacy)
}

#[tauri::command(async)]
pub fn import_soundfont(
    window: tauri::WebviewWindow,
    state: State<'_, SoundFontSlots>,
    store: State<'_, ToneStore>,
    tone: &str,
    path: String,
) -> Result<ToneSource, String> {
    let path = Path::new(&path);
    if !path.is_absolute() || !path.extension().is_some_and(|ext| ext.eq_ignore_ascii_case("sf2")) {
        return Err("请选择 .sf2 音色文件。".into());
    }
    crate::check_dialog_path(&window, path, "请先通过系统文件选择器选择 .sf2 音色文件。")?;
    let filename = path.file_name().unwrap_or_default().to_string_lossy();
    let bytes = read_limited(path, MAX_CUSTOM_SOUNDFONT_BYTES)?;
    install_soundfont_into_store(&state, &store, tone, &filename, &bytes)
}

const MAX_SOUNDFONT_HEADER: usize = 2048;

fn split_soundfont_upload(payload: &[u8]) -> Result<(&str, &[u8]), String> {
    let separator = payload.iter().take(MAX_SOUNDFONT_HEADER).position(|&b| b == 0)
        .ok_or("请选择有效的 .sf2 音色文件。")?;
    let filename = std::str::from_utf8(&payload[..separator]).map_err(|_| "音色名称不是有效文本。")?;
    let bytes = &payload[separator + 1..];
    if bytes.is_empty() || bytes.len() > MAX_CUSTOM_SOUNDFONT_BYTES {
        return Err("请选择 64 MiB 以内的非空 SoundFont 文件。".into());
    }
    Ok((filename, bytes))
}

#[tauri::command(async)]
pub fn import_soundfont_upload(
    state: State<'_, SoundFontSlots>,
    store: State<'_, ToneStore>,
    request: Request<'_>,
) -> Result<ToneSource, String> {
    let tone = request.headers().get("x-stringnote-tone").and_then(|v| v.to_str().ok()).ok_or("请选择目标音色槽。")?;
    let payload = crate::upload(&request, MAX_CUSTOM_SOUNDFONT_BYTES + MAX_SOUNDFONT_HEADER)?;
    let (filename, bytes) = split_soundfont_upload(&payload)?;
    install_soundfont_into_store(&state, &store, tone, filename, bytes)
}

/// Unified quick-slot SoundFont replacement (P1-4): imports into `ToneStore`'s asset library,
/// binds a dedicated `usr-slot-<tone>` preset, and promotes it as the category default so
/// Settings quick slots and Tone Studio share a single authoritative registry.
pub(crate) fn install_soundfont_into_store(
    state: &SoundFontSlots,
    store: &ToneStore,
    tone: &str,
    filename: &str,
    bytes: &[u8],
) -> Result<ToneSource, String> {
    state.ensure_writable()?;
    let index = slot_index(tone)?;
    let guitar = guitar_tone(tone)?;
    if filename.contains(['/', '\\']) || !Path::new(filename).extension().is_some_and(|ext| ext.eq_ignore_ascii_case("sf2")) {
        return Err("请选择 .sf2 音色文件。".into());
    }
    let name: String = filename.chars().filter(|ch| !ch.is_control()).take(180).collect();
    if name.is_empty() { return Err("音色名称无效。".into()); }

    let asset = store.import_sf2_bytes(&name, bytes)?;
    let sf2 = store.load_sf2_asset(&asset.id)?;
    let (label, target_program) = slot_label_and_program(tone);
    let (bank, program) = select_preset(&sf2, target_program)?;

    let mut spec = store.get_preset(default_preset_id_for(guitar))?;
    spec.id = format!("usr-slot-{tone}");
    spec.builtin = false;
    spec.name = format!("{label} ({})", asset.name);
    spec.author = "快捷音色槽".into();
    spec.category = tone.into();
    spec.source.kind = "external".into();
    spec.source.asset_id = asset.id;
    spec.source.asset_sha256 = Some(asset.sha256);
    spec.source.bank = bank;
    spec.source.program = program;
    spec.source.source_trait = SourceTrait::ProcessedExternal;

    let saved = store.save_quick_slot_preset(spec)?;
    store.set_category_default(tone, Some(saved.id))?;
    if let Ok(mut legacy) = state.legacy_slots.lock() {
        legacy[index] = ToneSource::default();
    }
    Ok(ToneSource { source: Some(asset.name), problem: None })
}

pub(crate) fn reset_soundfont_in_store(
    state: &SoundFontSlots,
    store: &ToneStore,
    tone: &str,
) -> Result<ToneSource, String> {
    state.ensure_writable()?;
    let index = slot_index(tone)?;
    let _ = guitar_tone(tone)?;
    store.set_category_default(tone, None)?;
    let _ = store.delete_preset(&format!("usr-slot-{tone}"));
    match fs::remove_file(slot_path(&state.directory, tone)) {
        Ok(()) => (),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => (),
        Err(error) => return Err(error.to_string()),
    }
    if let Ok(mut legacy) = state.legacy_slots.lock() {
        legacy[index] = ToneSource::default();
    }
    Ok(ToneSource::default())
}

#[tauri::command(async)]
pub fn reset_soundfont(
    state: State<'_, SoundFontSlots>,
    store: State<'_, ToneStore>,
    tone: &str,
) -> Result<ToneSource, String> {
    reset_soundfont_in_store(&state, &store, tone)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{SystemTime, UNIX_EPOCH};

    #[test]
    fn upload_preserves_unicode_name_and_raw_binary() {
        let mut payload = "古典吉他.sf2".as_bytes().to_vec();
        payload.extend_from_slice(b"\0RIFF\x00\xff");
        assert_eq!(split_soundfont_upload(&payload).unwrap(), ("古典吉他.sf2", &b"RIFF\x00\xff"[..]));
        assert!(split_soundfont_upload(b"abc.sf2\0").is_err());
        assert!(split_soundfont_upload(b"abc.sf2").is_err());
        assert!(split_soundfont_upload(b"\xff\0data").is_err());
    }

    #[test]
    fn malformed_upload_does_not_replace_existing_slot() {
        let _lock = crate::tones::tests::TONE_STORE_TEST_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        let stamp = SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_nanos();
        let directory = std::env::temp_dir().join(format!("stringnote-sf2-upload-{}-{stamp}", std::process::id()));
        fs::create_dir(&directory).unwrap();
        struct Cleanup(PathBuf);
        impl Drop for Cleanup { fn drop(&mut self) { let _ = fs::remove_dir_all(&self.0); } }
        let cleanup = Cleanup(directory);
        let state = SoundFontSlots::load(&cleanup.0, false);
        let store = ToneStore::load(&cleanup.0, false);
        assert!(install_soundfont_into_store(&state, &store, "steel", "古典吉他.sf2", b"not a soundfont").is_err());
        assert!(install_soundfont_into_store(&state, &store, "steel", "../古典吉他.sf2", b"data").is_err());
        let sources = quick_slot_sources(&store, &std::array::from_fn(|_| ToneSource::default())).unwrap();
        assert!(sources[0].source.is_none());
        let _ = stringnote_audio::clear_registered_presets();
    }
}
