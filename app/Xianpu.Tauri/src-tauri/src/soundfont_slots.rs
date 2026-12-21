use crate::backing::guitar_tone;
use serde::Serialize;
use std::{fs, io::{Read, Write}, path::{Path, PathBuf}, sync::Mutex, time::{SystemTime, UNIX_EPOCH}};
use stringnote_audio::{
    CustomSoundFont, MAX_CUSTOM_SOUNDFONT_BYTES, apply_prepared_custom_soundfont,
    prepare_custom_soundfont, set_custom_soundfont,
};
use tauri::{State, ipc::Request};

const TONES: [&str; 4] = ["steel", "nylon", "electric", "overdrive"];
const MAGIC: &[u8; 8] = b"XPSF2V1\n";

#[derive(Clone, Default, Serialize)]
pub struct ToneSource {
    source: Option<String>,
    problem: Option<String>,
}

pub struct SoundFontSlots {
    directory: PathBuf,
    read_only: bool,
    sources: Mutex<[ToneSource; 4]>,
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

impl SoundFontSlots {
    pub fn load(directory: &Path, read_only: bool) -> Self {
        let directory = directory.join("soundfonts");
        let enabled = !fs::read(directory.join("tone-shaping")).is_ok_and(|bytes| bytes == b"0");
        stringnote_audio::set_studio_tone(enabled);
        let sources = std::array::from_fn(|index| {
            let tone = TONES[index];
            let path = slot_path(&directory, tone);
            if !path.exists() { return ToneSource::default(); }
            match read_slot(&path).and_then(|(source, font)| {
                set_custom_soundfont(guitar_tone(tone)?, Some(font))?;
                Ok(source)
            }) {
                Ok(source) => source,
                Err(problem) => ToneSource { source: None, problem: Some(problem) },
            }
        });
        Self { directory, read_only, sources: Mutex::new(sources) }
    }

    fn ensure_writable(&self) -> Result<(), String> {
        if self.read_only { return Err("当前是只读旧曲库副本，未修改音色。".into()); }
        Ok(())
    }
}

fn slot_index(tone: &str) -> Result<usize, String> {
    TONES.iter().position(|&item| item == tone).ok_or_else(|| "找不到该吉他音色槽。".into())
}

#[tauri::command]
pub fn studio_tone_status() -> bool { stringnote_audio::studio_tone() }

#[tauri::command(async)]
pub fn set_studio_tone(state: State<'_, SoundFontSlots>, enabled: bool) -> Result<bool, String> {
    state.ensure_writable()?;
    let _guard = state.sources.lock().map_err(|error| error.to_string())?;
    fs::create_dir_all(&state.directory).map_err(|error| error.to_string())?;
    fs::write(state.directory.join("tone-shaping"), if enabled { b"1" } else { b"0" })
        .map_err(|error| error.to_string())?;
    stringnote_audio::set_studio_tone(enabled);
    Ok(enabled)
}

#[tauri::command]
pub fn soundfont_sources(state: State<'_, SoundFontSlots>) -> Result<[ToneSource; 4], String> {
    state.sources.lock().map(|items| (*items).clone()).map_err(|error| error.to_string())
}

#[tauri::command(async)]
pub fn import_soundfont(
    window: tauri::WebviewWindow,
    state: State<'_, SoundFontSlots>,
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
    install_soundfont(&state, tone, &filename, &bytes)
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
pub fn import_soundfont_upload(state: State<'_, SoundFontSlots>, request: Request<'_>) -> Result<ToneSource, String> {
    let tone = request.headers().get("x-stringnote-tone").and_then(|v| v.to_str().ok()).ok_or("请选择目标音色槽。")?;
    let payload = crate::upload(&request, MAX_CUSTOM_SOUNDFONT_BYTES + MAX_SOUNDFONT_HEADER)?;
    let (filename, bytes) = split_soundfont_upload(&payload)?;
    install_soundfont(&state, tone, filename, bytes)
}

fn install_soundfont(state: &SoundFontSlots, tone: &str, filename: &str, bytes: &[u8]) -> Result<ToneSource, String> {
    state.ensure_writable()?;
    let index = slot_index(tone)?;
    let guitar = guitar_tone(tone)?;
    if filename.contains(['/', '\\']) || !Path::new(filename).extension().is_some_and(|ext| ext.eq_ignore_ascii_case("sf2")) {
        return Err("请选择 .sf2 音色文件。".into());
    }
    let name: String = filename.chars().filter(|ch| !ch.is_control()).take(180).collect();
    if name.is_empty() { return Err("音色名称无效。".into()); }
    let font = CustomSoundFont::parse(bytes)?;
    let prepared = prepare_custom_soundfont(guitar, font)?;
    fs::create_dir_all(&state.directory).map_err(|error| error.to_string())?;
    let stamp = SystemTime::now().duration_since(UNIX_EPOCH).map_err(|error| error.to_string())?.as_nanos();
    let pending = state.directory.join(format!(".{tone}-{stamp}.tmp"));
    let write_result = (|| -> std::io::Result<()> {
        let mut file = fs::OpenOptions::new().write(true).create_new(true).open(&pending)?;
        file.write_all(MAGIC)?;
        file.write_all(name.as_bytes())?;
        file.write_all(&[0])?;
        file.write_all(bytes)?;
        file.sync_all()
    })();
    if let Err(error) = write_result {
        let _ = fs::remove_file(&pending);
        return Err(error.to_string());
    }
    let mut sources = state.sources.lock().map_err(|error| error.to_string())?;
    if let Err(error) = fs::rename(&pending, slot_path(&state.directory, tone)) {
        let _ = fs::remove_file(&pending);
        return Err(error.to_string());
    }
    apply_prepared_custom_soundfont(guitar, Some(prepared))?;
    let source = ToneSource { source: Some(name), problem: None };
    sources[index] = source.clone();
    Ok(source)
}

#[tauri::command(async)]
pub fn reset_soundfont(state: State<'_, SoundFontSlots>, tone: &str) -> Result<ToneSource, String> {
    state.ensure_writable()?;
    let index = slot_index(tone)?;
    let guitar = guitar_tone(tone)?;
    let mut sources = state.sources.lock().map_err(|error| error.to_string())?;
    match fs::remove_file(slot_path(&state.directory, tone)) {
        Ok(()) => (),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => (),
        Err(error) => return Err(error.to_string()),
    }
    set_custom_soundfont(guitar, None)?;
    sources[index] = ToneSource::default();
    Ok(sources[index].clone())
}

#[cfg(test)]
mod tests {
    use super::*;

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
        let stamp = SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_nanos();
        let directory = std::env::temp_dir().join(format!("stringnote-sf2-upload-{}-{stamp}", std::process::id()));
        fs::create_dir(&directory).unwrap();
        struct Cleanup(PathBuf);
        impl Drop for Cleanup { fn drop(&mut self) { let _ = fs::remove_dir_all(&self.0); } }
        let cleanup = Cleanup(directory);
        let state = SoundFontSlots { directory: cleanup.0.clone(), read_only: false, sources: Mutex::default() };
        let existing = slot_path(&state.directory, "steel");
        fs::write(&existing, b"old slot").unwrap();
        assert!(install_soundfont(&state, "steel", "古典吉他.sf2", b"not a soundfont").is_err());
        assert!(install_soundfont(&state, "steel", "../古典吉他.sf2", b"data").is_err());
        assert_eq!(fs::read(existing).unwrap(), b"old slot");
    }
}
