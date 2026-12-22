mod backing;
mod platform;
mod library_location;
mod print_pdf;
mod soundfont_slots;
mod share_gzip;
mod lan_commands;
mod lan_discovery;
mod lan_nearby;
mod lan_nearby_commands;
mod lan_nearby_files;
mod lan_share;

use backing::{BackingInfo, BackingState, TabPreviewRequest};
use serde::{Deserialize, Serialize};
use std::{
    io::Cursor,
    path::PathBuf,
    sync::{Arc, Mutex},
};
use stringnote_library::{
    BackupSummary, DeckBackingSettings, Entry, HistoryAction, HistoryState, LegacyImport,
    LegacyLibraryDetection, LegacyMigrationReport, Library, LibraryCustomChord, NotebookCard,
    ScoreState, Summary, detect_legacy_wpf_library_in,
};
use stringnote_score::{
    ChordEdit, LyricStructureEdit, MAX_LYRIC_BYTES, PracticePack, Score, ScoreDetails,
    ScoreHeaderEdit, TabEdit, Transpose, decode_json, decode_score_file,
};
use tauri::ipc::{InvokeBody, Request};
use tauri::{Manager, State};

const MAX_IMPORT_BYTES: usize = 64 * 1024 * 1024;

#[derive(Serialize)]
struct ImportedScore {
    id: String,
    revision: i64,
    score: Score,
    history: HistoryState,
    backing: Option<BackingInfo>,
}

fn activate(entry: Entry, backing: &BackingState) -> Result<ImportedScore, String> {
    let backing_info = backing.replace(
        Some(entry.id.clone()),
        entry.audio_path,
        entry.pack.backing,
    )?;
    Ok(ImportedScore {
        id: entry.id,
        revision: entry.revision,
        score: entry.pack.score,
        history: entry.history,
        backing: backing_info,
    })
}

fn upload<'a>(request: &'a Request<'_>, limit: usize) -> Result<std::borrow::Cow<'a, [u8]>, String> {
    upload_body(request.body(), limit)
}

fn upload_body(body: &InvokeBody, limit: usize) -> Result<std::borrow::Cow<'_, [u8]>, String> {
    use std::borrow::Cow;
    let limit_error = || format!("请选择 {} MiB 以内的非空文件。", limit / (1024 * 1024));
    let bytes: Cow<'_, [u8]> = match body {
        InvokeBody::Raw(bytes) => Cow::Borrowed(bytes),
        // Android Wry uses postMessage, so typed arrays arrive as JSON, not Raw.
        #[cfg(any(target_os = "android", test))]
        InvokeBody::Json(value) => {
            use base64::{Engine as _, engine::general_purpose::STANDARD};
            if let Some(encoded) = value.get("binaryBase64").and_then(serde_json::Value::as_str) {
                if encoded.is_empty() || encoded.len() > limit.div_ceil(3) * 4 { return Err(limit_error()); }
                Cow::Owned(STANDARD.decode(encoded).map_err(|_| "导入数据传输有误，请重新选择或复制。".to_string())?)
            } else if let Some(list) = value.as_array() {
                if list.is_empty() || list.len() > limit { return Err(limit_error()); }
                let bytes = list.iter().map(|value| value.as_u64().and_then(|n| u8::try_from(n).ok()))
                    .collect::<Option<Vec<_>>>().ok_or("导入数据格式无效。")?;
                Cow::Owned(bytes)
            } else { return Err("没有收到要导入的数据，请重新选择或粘贴。".into()); }
        }
        #[cfg(not(any(target_os = "android", test)))]
        InvokeBody::Json(_) => return Err("没有收到要导入的数据，请重新选择或粘贴。".into()),
    };
    if bytes.is_empty() || bytes.len() > limit { return Err(limit_error()); }
    Ok(bytes)
}

#[cfg(test)]
mod upload_tests {
    use super::*;
    #[test]
    fn accepts_android_ipc_and_preserves_exact_bytes() {
        let expected = [88, 80, 130, 0, 255];
        for body in [InvokeBody::Raw(expected.to_vec()), InvokeBody::Json(serde_json::json!(expected)),
            InvokeBody::Json(serde_json::json!({"binaryBase64":"WFCCAP8="}))] {
            assert_eq!(upload_body(&body, 5).unwrap().as_ref(), expected);
            assert!(upload_body(&body, 4).is_err());
        }
        for value in [serde_json::json!([256]), serde_json::json!([-1]), serde_json::json!([1.5]),
            serde_json::json!([]), serde_json::json!({"binaryBase64":"%%%%"}), serde_json::json!({})] {
            assert!(upload_body(&InvokeBody::Json(value), 1024).is_err());
        }
    }
}

#[tauri::command(async)]
fn create_score(
    state: State<'_, BackingState>,
    library: State<'_, Mutex<Library>>,
    category: Option<String>,
) -> Result<ImportedScore, String> {
    let mut score = Score::new_lyric_score();
    let category = category.as_deref().map(str::trim).filter(|value| !value.is_empty() && *value != "未分类");
    score.set_category(category.unwrap_or("弹唱"))?;
    store_import(
        PracticePack {
            score,
            audio: None,
            backing: None,
        },
        &library,
        &state,
    )
}

#[tauri::command(async)]
fn edit_score_details(
    library: State<'_, Mutex<Library>>,
    id: &str,
    revision: i64,
    details: ScoreDetails,
) -> Result<ScoreState, String> {
    library
        .lock()
        .map_err(|error| error.to_string())?
        .edit(id, revision, |score| score.edit_details(details))
        .map_err(|error| error.to_string())
}

#[derive(Serialize)]
struct HeaderScoreState {
    #[serde(flatten)]
    state: ScoreState,
    backing: Option<BackingInfo>,
}

#[tauri::command(async)]
fn edit_score_header(
    library: State<'_, Mutex<Library>>,
    id: &str,
    revision: i64,
    edit: ScoreHeaderEdit,
) -> Result<HeaderScoreState, String> {
    let (state, backing) = library
        .lock()
        .map_err(|error| error.to_string())?
        .edit_header(id, revision, edit)
        .map_err(|error| error.to_string())?;
    Ok(HeaderScoreState {
        state,
        backing: backing.map(BackingInfo::from),
    })
}

#[tauri::command(async)]
fn set_score_column_mode(
    library: State<'_, Mutex<Library>>,
    id: &str,
    revision: i64,
    mode: u8,
) -> Result<ScoreState, String> {
    library
        .lock()
        .map_err(|error| error.to_string())?
        .edit(id, revision, |score| score.set_column_mode(mode))
        .map_err(|error| error.to_string())
}

#[tauri::command(async)]
fn duplicate_library_score(
    library: State<'_, Mutex<Library>>,
    state: State<'_, BackingState>,
    id: &str,
    revision: i64,
) -> Result<ImportedScore, String> {
    let entry = library
        .lock()
        .map_err(|error| error.to_string())?
        .duplicate_score(id, revision)
        .map_err(|error| error.to_string())?;
    activate(entry, &state)
}

#[tauri::command(async)]
fn delete_library_score(
    library: State<'_, Mutex<Library>>,
    state: State<'_, BackingState>,
    id: &str,
    revision: i64,
) -> Result<(), String> {
    library
        .lock()
        .map_err(|error| error.to_string())?
        .delete_score(id, revision)
        .map_err(|error| error.to_string())?;
    state.clear_if_score(id)?;
    Ok(())
}

#[tauri::command(async)]
fn import_score(
    request: Request<'_>,
    state: State<'_, BackingState>,
    library: State<'_, Mutex<Library>>,
) -> Result<ImportedScore, String> {
    let bytes = upload(&request, MAX_IMPORT_BYTES)?;
    import_score_bytes(&bytes, &library, &state)
}

fn import_score_bytes(bytes: &[u8], library: &Mutex<Library>, backing: &BackingState) -> Result<ImportedScore, String> {
    store_import(decode_imported_score(bytes)?, library, backing)
}

fn decode_imported_score(bytes: &[u8]) -> Result<PracticePack, String> {
    let pack = if bytes.starts_with(b"PK") {
        PracticePack::read(Cursor::new(bytes)).map_err(|error| error.to_string())?
    } else {
        PracticePack {
            score: decode_score_file(bytes).map_err(|error| error.to_string())?,
            audio: None,
            backing: None,
        }
    };
    Ok(pack)
}

#[tauri::command(async)]
fn import_platform_open(
    inbox: State<'_, platform::file_open::OpenInbox>,
    backing: State<'_, BackingState>,
    library: State<'_, Mutex<Library>>,
    id: u64,
) -> Result<ImportedScore, String> {
    use std::io::Read;
    let path = inbox.take(id)?;
    if !path.is_file() { return Err("找不到要打开的曲谱或练琴包。".into()); }
    let file = std::fs::File::open(&path).map_err(|error| error.to_string())?;
    let mut bytes = Vec::new();
    file.take(MAX_IMPORT_BYTES as u64 + 1).read_to_end(&mut bytes).map_err(|error| error.to_string())?;
    if bytes.is_empty() || bytes.len() > MAX_IMPORT_BYTES {
        return Err("请选择 64 MiB 以内的非空曲谱或练琴包。".into());
    }
    let name = path.file_name().unwrap_or_default().to_string_lossy().to_ascii_lowercase();
    if (name.ends_with(".xianpu.zip") || name.ends_with(".xianpupack")) != bytes.starts_with(b"PK") {
        return Err("文件内容与曲谱或练琴包的后缀不一致。".into());
    }
    import_score_bytes(&bytes, &library, &backing)
}

#[cfg(test)]
mod score_import_tests {
    use super::*;

    #[test]
    fn practice_pack_rejects_unplayable_audio_before_any_library_write() {
        let directory = tempfile::tempdir().unwrap();
        let library = Mutex::new(Library::open(directory.path()).unwrap());
        let backing = BackingState::default();
        let existing = import_score_bytes(
            br#"{"Title":"Existing","Lines":[]}"#, &library, &backing
        ).unwrap();
        let archive = |channels| PracticePack {
            score: decode_score_file(br#"{"Title":"Practice","Lines":[]}"#).unwrap(),
            backing: Some(stringnote_score::BackingMetadata {
                audio_entry: "audio/practice.wav".into(),
                ..stringnote_score::BackingMetadata::default()
            }),
            audio: Some(test_pcm_wav(channels)),
        }.into_archive().unwrap();

        let error = import_score_bytes(&archive(4), &library, &backing).err().unwrap();
        assert!(error.contains("未导入") && error.contains("立体声"), "{error}");
        assert_eq!(library.lock().unwrap().song_count().unwrap(), 1);
        assert_eq!(library.lock().unwrap().score_meta(&existing.id).unwrap().revision, existing.revision);
        assert_eq!(std::fs::read_dir(directory.path().join("assets")).unwrap().count(), 0);

        let good = import_score_bytes(&archive(2), &library, &backing).unwrap();
        assert!(good.backing.is_some());
        assert_eq!(library.lock().unwrap().song_count().unwrap(), 2);
    }

    #[test]
    fn invalid_score_file_never_creates_a_library_entry() {
        let stamp = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_nanos();
        let path = std::env::temp_dir().join(format!("stringnote-import-{}-{stamp}", std::process::id()));
        std::fs::create_dir(&path).unwrap();
        struct TemporaryLibrary(PathBuf);
        impl Drop for TemporaryLibrary {
            fn drop(&mut self) { let _ = std::fs::remove_dir_all(&self.0); }
        }
        let directory = TemporaryLibrary(path);
        let library = Mutex::new(Library::open(&directory.0).unwrap());
        let backing = BackingState::default();
        let opened = import_score_bytes(br#"{"Title":"Existing","Lines":[]}"#, &library, &backing).unwrap();
        for (file, hint) in [
            (br#"{"mode":"vocal","parts":[{"lines":[{"main":"lyric"}]}]}"#.as_slice(), "AI 识谱与编排"),
            (br#"{"Title":"Not a score","other":true}"#, "不是弦笺单曲谱"),
            (br#"{"Songs":[]}"#, "导入旧版曲库"),
        ] {
            let error = import_score_bytes(file, &library, &backing).err().unwrap();
            assert!(error.contains(hint), "{error}");
            let library = library.lock().unwrap();
            assert_eq!(library.song_count().unwrap(), 1);
            let existing = library.score_meta(&opened.id).unwrap();
            assert_eq!(existing.title, "Existing");
            assert_eq!(existing.revision, opened.revision);
        }
    }
}

#[tauri::command(async)]
fn theory_chord_shapes(
    name: &str,
    tuning: [u8; 6],
    shape_id: Option<&str>,
) -> Vec<[Option<u8>; 6]> {
    if tuning == [40, 45, 50, 55, 59, 64]
        && let Some(shape) =
            shape_id.and_then(|id| stringnote_score::saved_chord_fingering(name, id))
    {
        return vec![shape];
    }
    stringnote_score::chord_fingerings(name, tuning)
}

#[tauri::command]
fn theory_identify_chord(notes: Vec<u8>) -> Vec<String> {
    stringnote_score::identify_chord(&notes)
}

#[tauri::command(async)]
fn score_chord_voicings(
    names: Vec<String>,
) -> std::collections::BTreeMap<String, Vec<stringnote_score::ChordVoicing>> {
    names
        .into_iter()
        .map(|name| {
            let choices = stringnote_score::score_chord_voicings(&name);
            (name, choices)
        })
        .collect()
}

#[tauri::command(async)]
fn set_score_chord_presentation(
    library: State<'_, Mutex<Library>>,
    id: &str,
    revision: i64,
    mode: &str,
    overview: bool,
) -> Result<ScoreState, String> {
    library
        .lock()
        .map_err(|error| error.to_string())?
        .edit(id, revision, |score| {
            score.set_chord_presentation(mode, overview)
        })
        .map_err(|error| error.to_string())
}

#[tauri::command(async)]
fn ai_arrangement_source(
    library: State<'_, Mutex<Library>>,
    id: &str,
    revision: i64,
) -> Result<stringnote_score::ArrangementSource, String> {
    let json = library
        .lock()
        .map_err(|error| error.to_string())?
        .export_score(id, revision)
        .map_err(|error| error.to_string())?;
    let score: Score = decode_json(json.as_bytes()).map_err(|error| error.to_string())?;
    Ok(score.arrangement_source())
}

#[tauri::command(async)]
fn append_ai_score(
    library: State<'_, Mutex<Library>>,
    id: &str,
    revision: i64,
    incoming: Score,
    preserve_intro: Option<bool>,
) -> Result<ScoreState, String> {
    library
        .lock()
        .map_err(|error| error.to_string())?
        .edit(id, revision, |score| {
            score.append_score_content(incoming, preserve_intro.unwrap_or(false))
        })
        .map_err(|error| error.to_string())
}

#[tauri::command(async)]
fn import_lyrics(
    request: Request<'_>,
    state: State<'_, BackingState>,
    library: State<'_, Mutex<Library>>,
) -> Result<ImportedScore, String> {
    let payload = upload(&request, MAX_LYRIC_BYTES + 1024)?;
    let separator = payload
        .iter()
        .position(|&byte| byte == 0)
        .ok_or("歌词导入请求缺少标题。")?;
    let title = std::str::from_utf8(&payload[..separator]).map_err(|error| error.to_string())?;
    let score = Score::import_lyrics(&payload[separator + 1..], title)
        .map_err(|error| error.to_string())?;
    store_import(
        PracticePack {
            score,
            audio: None,
            backing: None,
        },
        &library,
        &state,
    )
}

fn validate_playable_backing(audio: &[u8]) -> Result<(), String> {
    stringnote_audio::Track::decode(Arc::from(audio)).map(|_| ())
}

pub(crate) fn validate_practice_pack_audio(pack: &PracticePack) -> Result<(), String> {
    match (&pack.backing, &pack.audio) {
        (None, None) => Ok(()),
        (Some(_), Some(audio)) => validate_playable_backing(audio)
            .map_err(|error| format!("练琴包的伴奏无法播放，未导入。{error}")),
        _ => Err("练琴包的伴奏与设置不完整，未导入。".into()),
    }
}

#[cfg(test)]
pub(crate) fn test_pcm_wav(channels: u16) -> Vec<u8> {
    let rate = 8_000_u32;
    let alignment = channels * 2;
    let size = 4 * rate * u32::from(alignment);
    let mut wav = Vec::new();
    wav.extend(b"RIFF");
    wav.extend((36 + size).to_le_bytes());
    wav.extend(b"WAVEfmt ");
    wav.extend(16_u32.to_le_bytes());
    wav.extend(1_u16.to_le_bytes());
    wav.extend(channels.to_le_bytes());
    wav.extend(rate.to_le_bytes());
    wav.extend((rate * u32::from(alignment)).to_le_bytes());
    wav.extend(alignment.to_le_bytes());
    wav.extend(16_u16.to_le_bytes());
    wav.extend(b"data");
    wav.extend(size.to_le_bytes());
    wav.resize((44 + size) as usize, 0);
    wav
}

fn store_import(
    pack: PracticePack,
    library: &Mutex<Library>,
    backing: &BackingState,
) -> Result<ImportedScore, String> {
    validate_practice_pack_audio(&pack)?;
    let entry = library
        .lock()
        .map_err(|error| error.to_string())?
        .import(pack)
        .map_err(|error| error.to_string())?;
    activate(entry, backing)
}

#[tauri::command(async)]
fn attach_backing(
    request: Request<'_>,
    state: State<'_, BackingState>,
    library: State<'_, Mutex<Library>>,
) -> Result<ImportedScore, String> {
    let header = |name| {
        request
            .headers()
            .get(name)
            .and_then(|value| value.to_str().ok())
            .ok_or("伴奏导入请求缺少曲谱信息。")
    };
    let id = header("x-score-id")?;
    let revision = header("x-score-revision")?
        .parse()
        .map_err(|_| "曲谱版本无效。")?;
    let payload = upload(&request, MAX_IMPORT_BYTES + 1024)?;
    let separator = payload
        .iter()
        .take(1024)
        .position(|&byte| byte == 0)
        .ok_or("伴奏导入请求缺少文件名。")?;
    let filename = std::str::from_utf8(&payload[..separator]).map_err(|error| error.to_string())?;
    let audio = &payload[separator + 1..];
    if audio.is_empty() || audio.len() > MAX_IMPORT_BYTES {
        return Err("请选择 64 MiB 以内的非空音频。".into());
    }
    validate_playable_backing(audio)?;
    let entry = {
        let mut library = library.lock().map_err(|error| error.to_string())?;
        library
            .attach_backing(id, revision, filename, audio.to_vec())
            .map_err(|error| error.to_string())?
    };
    activate(entry, &state)
}

#[tauri::command(async)]
fn detach_backing(
    state: State<'_, BackingState>,
    library: State<'_, Mutex<Library>>,
    id: &str,
    revision: i64,
) -> Result<ImportedScore, String> {
    let entry = library
        .lock()
        .map_err(|error| error.to_string())?
        .detach_backing(id, revision)
        .map_err(|error| error.to_string())?;
    activate(entry, &state)
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct DeckBridgeUpload {
    filename: String,
    target: Option<DeckBridgeTarget>,
    loop_range: Option<(f64, f64)>,
    speed: Option<f64>,
    tonic: Option<u8>,
    minor: bool,
}

#[derive(Deserialize)]
struct DeckBridgeTarget {
    id: String,
    revision: i64,
}

#[tauri::command(async)]
fn bind_deck_track(
    request: Request<'_>,
    state: State<'_, BackingState>,
    library: State<'_, Mutex<Library>>,
) -> Result<ImportedScore, String> {
    const HEADER_LIMIT: usize = 4096;
    let payload = upload(&request, MAX_IMPORT_BYTES + HEADER_LIMIT)?;
    let separator = payload.iter().take(HEADER_LIMIT).position(|&byte| byte == 0)
        .ok_or("真歌导入请求缺少曲目信息。")?;
    let header: DeckBridgeUpload = serde_json::from_slice(&payload[..separator])
        .map_err(|error| error.to_string())?;
    let audio = &payload[separator + 1..];
    if audio.is_empty() || audio.len() > MAX_IMPORT_BYTES {
        return Err("请选择 64 MiB 以内的非空音频。".into());
    }
    let duration = stringnote_audio::Track::decode(Arc::from(audio))?.duration();
    let loop_range = header.loop_range.map(|(a, b)| {
        if !a.is_finite() || !b.is_finite() || a < 0.0 || b > duration + 0.1 || b.min(duration) - a < 0.1 {
            Err("A–B 超出该伴奏时长，请在真歌页重设循环。")
        } else {
            Ok((a, b.min(duration)))
        }
    }).transpose()?;
    let settings = DeckBackingSettings {
        loop_range,
        speed: header.speed,
        tonic: header.tonic,
        minor: header.minor,
    };
    let target = header.target.as_ref().map(|target| (target.id.as_str(), target.revision));
    let entry = library.lock().map_err(|error| error.to_string())?
        .bind_deck_track(target, &header.filename, audio.to_vec(), settings)
        .map_err(|error| error.to_string())?;
    activate(entry, &state)
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct SavePracticeSettingsRequest {
    id: String,
    revision: i64,
    bpm: i32,
    sync_offset: f64,
    loop_range: Option<(f64, f64)>,
    speed_ratio: Option<f64>,
}

#[tauri::command(async)]
fn save_practice_settings(
    state: State<'_, BackingState>,
    library: State<'_, Mutex<Library>>,
    request: SavePracticeSettingsRequest,
) -> Result<(i64, BackingInfo), String> {
    if let Some((_, end)) = request.loop_range
        && state.validate_loop_end_for(&request.id, end)?.is_none()
    {
        let audio_path = {
            let library = library.lock().map_err(|error| error.to_string())?;
            library
                .load_for_playback(&request.id)
                .map_err(|error| error.to_string())?
                .audio_path
                .ok_or_else(|| "当前谱面没有伴奏。".to_string())?
        };
        let track = stringnote_audio::Track::open(&audio_path)
            .map_err(|error| format!("已保存的伴奏无法播放，可更换音频。{error}"))?;
        if end > track.duration() {
            return Err("B 点不能超过伴奏时长。".into());
        }
    }
    let mut library = library.lock().map_err(|error| error.to_string())?;
    library
        .save_practice_settings(
            &request.id,
            request.revision,
            request.bpm,
            request.sync_offset,
            request.loop_range,
            request.speed_ratio,
        )
        .map(|(revision, metadata)| (revision, metadata.into()))
        .map_err(|error| error.to_string())
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct MoveChordRequest {
    line_index: usize,
    chord_index: usize,
    position: i32,
    before_char: bool,
    target_line_index: Option<usize>,
}

#[tauri::command(async)]
fn move_chord(
    library: State<'_, Mutex<Library>>,
    id: &str,
    revision: i64,
    request: MoveChordRequest,
) -> Result<ScoreState, String> {
    library
        .lock()
        .map_err(|error| error.to_string())?
        .edit(id, revision, |score| {
            score.relocate_chord(
                request.line_index,
                request.chord_index,
                request.target_line_index.unwrap_or(request.line_index),
                request.position,
                request.before_char,
            )
        })
        .map_err(|error| error.to_string())
}

#[tauri::command(async)]
fn edit_chord(
    library: State<'_, Mutex<Library>>,
    id: &str,
    revision: i64,
    line_index: usize,
    edit: ChordEdit,
) -> Result<ScoreState, String> {
    library
        .lock()
        .map_err(|error| error.to_string())?
        .edit(id, revision, |score| score.edit_chord(line_index, edit))
        .map_err(|error| error.to_string())
}

#[tauri::command(async)]
fn remove_score_palette_chord(
    library: State<'_, Mutex<Library>>,
    id: &str,
    revision: i64,
    key: &str,
    name: &str,
) -> Result<ScoreState, String> {
    library.lock().map_err(|error| error.to_string())?
        .edit(id, revision, |score| score.remove_palette_chord(key, name))
        .map_err(|error| error.to_string())
}

#[tauri::command(async)]
fn add_score_palette_chord(
    library: State<'_, Mutex<Library>>,
    id: &str,
    revision: i64,
    entry: stringnote_score::CustomPaletteChord,
) -> Result<ScoreState, String> {
    library
        .lock()
        .map_err(|error| error.to_string())?
        .edit(id, revision, |score| score.add_palette_chord(entry))
        .map_err(|error| error.to_string())
}

#[tauri::command(async)]
fn optimize_score_voicings(
    library: State<'_, Mutex<Library>>,
    id: &str,
    revision: i64,
) -> Result<ScoreState, String> {
    library
        .lock()
        .map_err(|error| error.to_string())?
        .edit(id, revision, |score| {
            score.optimize_chord_voicings();
            Ok(())
        })
        .map_err(|error| error.to_string())
}

#[tauri::command(async)]
fn edit_lyric(
    library: State<'_, Mutex<Library>>,
    id: &str,
    revision: i64,
    line_index: usize,
    text: &str,
    alternate: Option<&str>,
) -> Result<ScoreState, String> {
    library
        .lock()
        .map_err(|error| error.to_string())?
        .edit(id, revision, |score| {
            let line = score.lines.get_mut(line_index).ok_or("歌词行不存在。")?;
            if let Some(alternate) = alternate {
                return line.edit_stacked_text(text, alternate);
            }
            line.edit_text(text);
            Ok(())
        })
        .map_err(|error| error.to_string())
}

#[tauri::command(async)]
fn align_stacked_lyrics(primary: &str, alternate: &str) -> String {
    alternate
        .split('\n')
        .map(|row| stringnote_score::align_alternate_lyric(primary, row))
        .collect::<Vec<_>>()
        .join("\n")
}

#[tauri::command(async)]
fn edit_lyric_structure(
    library: State<'_, Mutex<Library>>,
    id: &str,
    revision: i64,
    edit: LyricStructureEdit,
) -> Result<ScoreState, String> {
    library
        .lock()
        .map_err(|error| error.to_string())?
        .edit(id, revision, |score| score.edit_lyric_structure(edit))
        .map_err(|error| error.to_string())
}

#[tauri::command(async)]
fn preview_lyric_structure(
    library: State<'_, Mutex<Library>>,
    id: &str,
    revision: i64,
    edits: Vec<LyricStructureEdit>,
) -> Result<Score, String> {
    let json = library.lock().map_err(|error| error.to_string())?
        .export_score(id, revision).map_err(|error| error.to_string())?;
    let mut score: Score = decode_json(json.as_bytes()).map_err(|error| error.to_string())?;
    score.edit_lyric_structure(LyricStructureEdit::Batch { edits })?;
    Ok(score)
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct StartTabPreviewRequest {
    id: String,
    revision: i64,
    section: usize,
    bpm: f64,
    tone: Option<String>,
    loop_bars: Option<[usize; 2]>,
    count_in: Option<bool>,
    from_editor: Option<bool>,
    editor_session: Option<String>,
    click_volume: Option<f32>,
}

#[tauri::command(async)]
fn start_tab_preview(
    library: State<'_, Mutex<Library>>,
    state: State<'_, BackingState>,
    request: StartTabPreviewRequest,
    generation: u32,
) -> Result<(), String> {
    let tone = backing::guitar_tone(request.tone.as_deref().unwrap_or("steel"))?;
    let json = library
        .lock()
        .map_err(|error| error.to_string())?
        .export_score(&request.id, request.revision)
        .map_err(|error| error.to_string())?;
    let score: Score = decode_json(json.as_bytes()).map_err(|error| error.to_string())?;
    let from_editor = request.from_editor.unwrap_or(false);
    let steps = match (from_editor, request.loop_bars) {
        (true, range) => score.tab_editor_preview(request.section, range)?,
        (false, Some(range)) => score.tab_loop_preview(request.section, range)?,
        (false, None) => score.tab_editor_preview(request.section, None)?,
    };
    let meter = steps.first().filter(|_| request.count_in.unwrap_or(false))
        .map(|step| score.tab_sections[request.section].playback_meter(step.bar));
    let click = request.click_volume.map(|gain| {
        let tab = &score.tab_sections[request.section];
        let meters = (0..tab.bars.len()).map(|bar| tab.playback_meter(bar)).collect();
        (meters, gain)
    });
    state.start_tab_preview(TabPreviewRequest {
        steps,
        bpm: request.bpm,
        tone,
        looping: request.loop_bars.is_some(),
        count_in: meter,
        follow_columns: from_editor,
        editor_session: request.editor_session,
        click,
    }, generation)
}

#[tauri::command(async)]
fn tab_midi_steps(
    library: State<'_, Mutex<Library>>,
    id: &str,
    revision: i64,
    section: usize,
) -> Result<Vec<stringnote_score::TabPlaybackStep>, String> {
    let json = library.lock().map_err(|error| error.to_string())?
        .export_score(id, revision).map_err(|error| error.to_string())?;
    let score: Score = decode_json(json.as_bytes()).map_err(|error| error.to_string())?;
    score.tab_editor_preview(section, None).map_err(str::to_owned)
}

#[tauri::command(async)]
fn lyric_midi_pitches(
    library: State<'_, Mutex<Library>>,
    id: &str,
    revision: i64,
) -> Result<std::collections::BTreeMap<String, Vec<u8>>, String> {
    let json = library.lock().map_err(|error| error.to_string())?
        .export_score(id, revision).map_err(|error| error.to_string())?;
    let score: Score = decode_json(json.as_bytes()).map_err(|error| error.to_string())?;
    Ok(score.lyric_midi_pitches())
}

#[tauri::command(async)]
fn edit_tab(
    library: State<'_, Mutex<Library>>,
    id: &str,
    revision: i64,
    edit: TabEdit,
) -> Result<ScoreState, String> {
    library
        .lock()
        .map_err(|error| error.to_string())?
        .edit(id, revision, |score| score.edit_tab(edit))
        .map_err(|error| error.to_string())
}

#[tauri::command(async)]
fn transpose_score(
    library: State<'_, Mutex<Library>>,
    id: &str,
    revision: i64,
    edit: Transpose,
) -> Result<ScoreState, String> {
    library
        .lock()
        .map_err(|error| error.to_string())?
        .edit(id, revision, |score| score.transpose(edit))
        .map_err(|error| error.to_string())
}

#[tauri::command(async)]
fn apply_capo_recommendation(
    library: State<'_, Mutex<Library>>,
    id: &str,
    revision: i64,
    to_key: String,
    capo: u8,
) -> Result<ScoreState, String> {
    library
        .lock()
        .map_err(|error| error.to_string())?
        .edit(id, revision, |score| {
            score.apply_capo_recommendation(to_key, capo)
        })
        .map_err(|error| error.to_string())
}

#[tauri::command(async)]
fn move_score_history(
    library: State<'_, Mutex<Library>>,
    id: &str,
    revision: i64,
    action: HistoryAction,
) -> Result<ScoreState, String> {
    library
        .lock()
        .map_err(|error| error.to_string())?
        .move_history(id, revision, action)
        .map_err(|error| error.to_string())
}

#[tauri::command(async)]
fn export_practice_pack(
    library: State<'_, Mutex<Library>>,
    id: &str,
    revision: i64,
) -> Result<tauri::ipc::Response, String> {
    let entry = library
        .lock()
        .map_err(|error| error.to_string())?
        .load(id)
        .map_err(|error| error.to_string())?;
    if entry.revision != revision {
        return Err("曲谱已更新，请重新打开。".into());
    }
    entry
        .pack
        .into_archive()
        .map(tauri::ipc::Response::new)
        .map_err(|error| error.to_string())
}

#[tauri::command(async)]
fn peek_library_scores(
    library: State<'_, Mutex<Library>>,
    limit: Option<usize>,
) -> Result<Vec<Score>, String> {
    library
        .lock()
        .map_err(|error| error.to_string())?
        .recent_scores_for_listening(limit.unwrap_or(16))
        .map_err(|error| error.to_string())
}

#[tauri::command(async)]
fn export_score(
    library: State<'_, Mutex<Library>>,
    id: &str,
    revision: i64,
) -> Result<String, String> {
    library
        .lock()
        .map_err(|error| error.to_string())?
        .export_score(id, revision)
        .map_err(|error| error.to_string())
}

#[tauri::command(async)]
fn set_score_favorite(
    library: State<'_, Mutex<Library>>,
    id: &str,
    revision: i64,
    favorite: bool,
) -> Result<ScoreState, String> {
    library
        .lock()
        .map_err(|error| error.to_string())?
        .edit(id, revision, |score| {
            score.set_favorite(favorite);
            Ok(())
        })
        .map_err(|error| error.to_string())
}

#[tauri::command(async)]
fn list_library_categories(library: State<'_, Mutex<Library>>) -> Result<Vec<stringnote_library::CategoryCount>, String> {
    library
        .lock()
        .map_err(|error| error.to_string())?
        .category_counts()
        .map_err(|error| error.to_string())
}

#[tauri::command(async)]
fn create_library_category(library: State<'_, Mutex<Library>>, label: &str) -> Result<(), String> {
    library.lock().map_err(|error| error.to_string())?
        .create_category(label).map_err(|error| error.to_string())
}

#[tauri::command(async)]
fn change_library_category(
    library: State<'_, Mutex<Library>>,
    source: &str,
    rename_to: Option<&str>,
    current_id: Option<&str>,
) -> Result<stringnote_library::CategoryChange, String> {
    library
        .lock()
        .map_err(|error| error.to_string())?
        .change_category(source, rename_to, current_id)
        .map_err(|error| error.to_string())
}

#[tauri::command(async)]
fn search_library(
    library: State<'_, Mutex<Library>>,
    query: &str,
    favorites_only: Option<bool>,
    backing_only: Option<bool>,
    category: Option<&str>,
    sort: Option<stringnote_library::LibrarySort>,
) -> Result<Vec<Summary>, String> {
    library
        .lock()
        .map_err(|error| error.to_string())?
        .search_with_options(
            query,
            favorites_only.unwrap_or(false),
            backing_only.unwrap_or(false),
            category,
            sort.unwrap_or_default(),
        )
        .map_err(|error| error.to_string())
}

#[tauri::command(async)]
fn peek_library_score_meta(
    library: State<'_, Mutex<Library>>,
    id: &str,
) -> Result<stringnote_library::ScoreMeta, String> {
    library
        .lock()
        .map_err(|error| error.to_string())?
        .score_meta(id)
        .map_err(|error| error.to_string())
}

#[tauri::command(async)]
fn rehearsal_song_titles(
    library: State<'_, Mutex<Library>>,
    ids: Vec<String>,
) -> Result<Vec<(String, String)>, String> {
    library.lock().map_err(|error| error.to_string())?
        .rehearsal_song_titles(&ids)
        .map_err(|error| error.to_string())
}

#[tauri::command(async)]
fn open_library_score(
    library: State<'_, Mutex<Library>>,
    state: State<'_, BackingState>,
    id: &str,
) -> Result<ImportedScore, String> {
    let entry = library
        .lock()
        .map_err(|error| error.to_string())?
        .load_for_playback(id)
        .map_err(|error| error.to_string())?;
    activate(entry, &state)
}

#[tauri::command(async)]
fn read_legacy_drill_log(
    app: tauri::AppHandle,
    request: Request<'_>,
) -> Result<stringnote_library::LegacyDrillLog, String> {
    let bytes = upload(&request, 128 * 1024 * 1024)?;
    let scratch = app.path().app_cache_dir().ok();
    stringnote_library::read_legacy_drill_log_in(&bytes, scratch.as_deref())
        .map_err(|error| error.to_string())
}

#[tauri::command(async)]
fn read_legacy_theory_notes(
    app: tauri::AppHandle,
    request: Request<'_>,
) -> Result<Vec<serde_json::Value>, String> {
    let bytes = upload(&request, 128 * 1024 * 1024)?;
    let scratch = app.path().app_cache_dir().ok();
    stringnote_library::read_legacy_theory_notes_in(&bytes, scratch.as_deref())
        .map_err(|error| error.to_string())
}

#[tauri::command(async)]
fn import_legacy_backing(
    window: tauri::WebviewWindow,
    library: State<'_, Mutex<Library>>,
    db_path: String,
    source_directory: String,
    song_id: Option<String>,
) -> Result<stringnote_library::LegacyBackingImport, String> {
    use std::io::Read;
    const MAX_DB_BYTES: u64 = 128 * 1024 * 1024;
    let path = std::path::Path::new(&db_path);
    let source_dir = std::path::Path::new(&source_directory);
    if !path.is_absolute() || !source_dir.is_absolute() {
        return Err("请选择旧版数据库备份与原曲库目录。".into());
    }
    check_dialog_path(&window, path, "请先通过系统文件选择器选择旧版数据库备份。")?;
    check_dialog_path(&window, source_dir, "请先通过系统文件选择器选择旧版曲库目录。")?;
    if !std::fs::symlink_metadata(path).is_ok_and(|meta| meta.is_file()) {
        return Err("请选择有效的旧版数据库备份文件。".into());
    }
    let file = std::fs::File::open(path).map_err(|error| error.to_string())?;
    let mut snapshot = Vec::new();
    file.take(MAX_DB_BYTES + 1).read_to_end(&mut snapshot).map_err(|error| error.to_string())?;
    if snapshot.len() as u64 > MAX_DB_BYTES {
        return Err("旧版数据库备份不能超过 128 MiB。".into());
    }
    // Probe audio durations outside Mutex<Library> and SQLite write transactions.
    let durations = stringnote_library::probe_legacy_backing_durations(&snapshot, source_dir, &|bytes| {
        stringnote_audio::Track::decode(Arc::from(bytes)).ok().map(|track| track.duration())
    });
    library.lock().map_err(|error| error.to_string())?
        .import_legacy_backing_scoped(&snapshot, source_dir, song_id.as_deref(), |bytes| {
            stringnote_library::lookup_probed_duration(&durations, bytes)
        })
        .map_err(|error| error.to_string())
}

#[tauri::command(async)]
fn import_legacy_library(
    library: State<'_, Mutex<Library>>,
    request: Request<'_>,
) -> Result<LegacyImport, String> {
    let bytes = upload(&request, 128 * 1024 * 1024)?;
    let mut library = library.lock().map_err(|error| error.to_string())?;
    if bytes.starts_with(b"SQLite format 3\0") {
        library.import_legacy_snapshot(&bytes)
    } else {
        library.import_legacy_json(&bytes)
    }
    .map_err(|error| error.to_string())
}

#[derive(Deserialize)]
struct DeckLibraryUpload {
    filename: String,
    #[serde(default)]
    mime: String,
    added: i64,
    #[serde(default)]
    settings: stringnote_library::RealSongSettings,
}

#[derive(Serialize)]
struct DeckLibraryResult { id: String, added: bool }

#[tauri::command(async)]
fn add_real_song_track(request: Request<'_>, library: State<'_, Mutex<Library>>) -> Result<DeckLibraryResult, String> {
    const HEADER_LIMIT: usize = 65_536;
    let payload = upload(&request, stringnote_library::MAX_DECK_AUDIO_BYTES + HEADER_LIMIT)?;
    let offset = payload.iter().take(HEADER_LIMIT).position(|&byte| byte == 0).ok_or("真歌请求缺少曲目信息。")?;
    let header: DeckLibraryUpload = serde_json::from_slice(&payload[..offset]).map_err(|error| error.to_string())?;
    let (id, added) = library.lock().map_err(|error| error.to_string())?
        .add_real_song_track(&header.filename, &header.mime, header.added, header.settings, &payload[offset + 1..])
        .map_err(|error| error.to_string())?;
    Ok(DeckLibraryResult { id, added })
}

#[tauri::command(async)]
fn list_real_song_tracks(library: State<'_, Mutex<Library>>) -> Result<Vec<stringnote_library::RealSongTrack>, String> {
    library.lock().map_err(|error| error.to_string())?.real_song_tracks().map_err(|error| error.to_string())
}

#[tauri::command(async)]
fn read_real_song_audio(id: &str, library: State<'_, Mutex<Library>>) -> Result<tauri::ipc::Response, String> {
    let bytes = library.lock().map_err(|error| error.to_string())?.real_song_audio(id).map_err(|error| error.to_string())?;
    Ok(tauri::ipc::Response::new(bytes))
}

#[tauri::command(async)]
fn store_real_song_settings(id: &str, settings: stringnote_library::RealSongSettings, library: State<'_, Mutex<Library>>) -> Result<(), String> {
    library.lock().map_err(|error| error.to_string())?.store_real_song_settings(id, settings).map_err(|error| error.to_string())
}

#[tauri::command(async)]
fn remove_real_song_track(id: &str, library: State<'_, Mutex<Library>>) -> Result<(), String> {
    library.lock().map_err(|error| error.to_string())?.remove_real_song_track(id).map_err(|error| error.to_string())
}

#[tauri::command(async)]
fn load_drill_progress(library: State<'_, Mutex<Library>>) -> Result<stringnote_library::DrillProgress, String> {
    library.lock().map_err(|error| error.to_string())?.drill_progress().map_err(|error| error.to_string())
}

#[tauri::command(async)]
fn merge_drill_progress(library: State<'_, Mutex<Library>>, progress: stringnote_library::DrillProgress) -> Result<stringnote_library::DrillProgress, String> {
    library.lock().map_err(|error| error.to_string())?.merge_drill_progress(progress).map_err(|error| error.to_string())
}

#[tauri::command(async)]
fn load_theory_notebook(library: State<'_, Mutex<Library>>) -> Result<Vec<NotebookCard>, String> {
    library.lock().map_err(|error| error.to_string())?.theory_notebook().map_err(|error| error.to_string())
}

#[tauri::command(async)]
fn save_theory_notebook(library: State<'_, Mutex<Library>>, cards: Vec<NotebookCard>) -> Result<(), String> {
    library.lock().map_err(|error| error.to_string())?.save_theory_notebook(&cards).map_err(|error| error.to_string())
}

#[tauri::command(async)]
fn merge_theory_notebook(library: State<'_, Mutex<Library>>, cards: Vec<NotebookCard>) -> Result<Vec<NotebookCard>, String> {
    library.lock().map_err(|error| error.to_string())?.merge_theory_notebook(cards).map_err(|error| error.to_string())
}

#[tauri::command(async)]
fn preview_media_cleanup(library: State<'_, Mutex<Library>>) -> Result<stringnote_library::MediaCleanupPreview, String> {
    library.lock().map_err(|error| error.to_string())?.preview_media_cleanup().map_err(|error| error.to_string())
}

#[tauri::command(async)]
fn cleanup_unused_media(library: State<'_, Mutex<Library>>, token: &str) -> Result<stringnote_library::MediaCleanupResult, String> {
    library.lock().map_err(|error| error.to_string())?.cleanup_unused_media(token).map_err(|error| error.to_string())
}

#[tauri::command(async)]
fn list_library_snapshots(library: State<'_, Mutex<Library>>) -> Result<Vec<stringnote_library::LibrarySnapshot>, String> {
    library.lock().map_err(|error| error.to_string())?.list_snapshots().map_err(|error| error.to_string())
}

#[tauri::command(async)]
fn create_library_snapshot(library: State<'_, Mutex<Library>>, manual: bool) -> Result<Option<stringnote_library::LibrarySnapshot>, String> {
    let library = library.lock().map_err(|error| error.to_string())?;
    let snapshot = if manual { library.create_manual_snapshot().map(Some) }
        else { library.maybe_create_auto_snapshot() };
    snapshot.map_err(|error| error.to_string())
}

#[tauri::command(async)]
fn restore_library_snapshot(library: State<'_, Mutex<Library>>, state: State<'_, BackingState>, id: &str) -> Result<(), String> {
    library.lock().map_err(|error| error.to_string())?.restore_snapshot(id).map_err(|error| error.to_string())?;
    state.replace(None, None, None)?;
    Ok(())
}

#[tauri::command(async)]
fn export_library_backup(
    library: State<'_, Mutex<Library>>,
) -> Result<tauri::ipc::Response, String> {
    let bytes = library
        .lock()
        .map_err(|error| error.to_string())?
        .export_backup()
        .map_err(|error| error.to_string())?;
    Ok(tauri::ipc::Response::new(bytes))
}

#[tauri::command(async)]
fn restore_library_backup(
    library: State<'_, Mutex<Library>>,
    state: State<'_, BackingState>,
    request: Request<'_>,
) -> Result<BackupSummary, String> {
    let bytes = upload(&request, 512 * 1024 * 1024)?;
    let summary = library
        .lock()
        .map_err(|error| error.to_string())?
        .restore_backup(&bytes)
        .map_err(|error| error.to_string())?;
    let _ = state.replace(None, None, None);
    Ok(summary)
}

#[cfg(not(any(target_os = "android", target_os = "ios")))]
pub(crate) fn check_dialog_path(
    window: &tauri::WebviewWindow,
    path: &std::path::Path,
    message: &str,
) -> Result<(), String> {
    use tauri_plugin_fs::FsExt;
    if window.try_fs_scope().is_some_and(|scope| scope.is_allowed(path)) {
        Ok(())
    } else {
        Err(message.into())
    }
}

#[cfg(any(target_os = "android", target_os = "ios"))]
pub(crate) fn check_dialog_path(
    _window: &tauri::WebviewWindow,
    _path: &std::path::Path,
    _message: &str,
) -> Result<(), String> {
    Err("移动端请通过系统文件选择器导入，不支持直接读取文件路径。".into())
}

#[cfg(not(any(target_os = "android", target_os = "ios")))]
fn check_backup_dialog_path(window: &tauri::WebviewWindow, path: &std::path::Path) -> Result<(), String> {
    check_dialog_path(window, path, "请先通过系统文件选择器选择备份文件。")
}

#[cfg(not(any(target_os = "android", target_os = "ios")))]
#[tauri::command(async)]
fn export_library_backup_to_path(
    window: tauri::WebviewWindow,
    library: State<'_, Mutex<Library>>,
    path: PathBuf,
) -> Result<(), String> {
    check_backup_dialog_path(&window, &path)?;
    library.lock().map_err(|error| error.to_string())?
        .export_backup_to_path(&path).map_err(|error| error.to_string())
}

#[cfg(not(any(target_os = "android", target_os = "ios")))]
#[tauri::command(async)]
fn restore_library_backup_from_path(
    window: tauri::WebviewWindow,
    library: State<'_, Mutex<Library>>,
    state: State<'_, BackingState>,
    path: PathBuf,
) -> Result<BackupSummary, String> {
    check_backup_dialog_path(&window, &path)?;
    let summary = library.lock().map_err(|error| error.to_string())?
        .restore_backup_from_path(&path).map_err(|error| error.to_string())?;
    let _ = state.replace(None, None, None);
    Ok(summary)
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let builder = tauri::Builder::default();
    #[cfg(target_os = "windows")]
    let builder = platform::desktop_plugins(builder);
    #[cfg(target_os = "android")]
    let builder = platform::android_plugins(builder);
    let application = builder
        .manage(BackingState::default())
        .manage(lan_commands::LanCommands::default())
        .manage(lan_nearby_commands::NearbyCommands::default())
        .manage(platform::file_open::OpenInbox::default())
        .setup(|app| {
            let override_path = std::env::var_os("XIANPU_TAURI_DATA_DIR").map(PathBuf::from);
            let config = app.path().app_config_dir()?;
            if !platform::configure_file_open(app.handle(), override_path.as_deref().unwrap_or(&config))
                .map_err(std::io::Error::other)?
            {
                app.handle().exit(0);
                return Ok(());
            }
            #[cfg(target_os = "android")]
            let (library, location) = library_location::LibraryLocation::start_android(app.path().app_data_dir()?)
                .map_err(std::io::Error::other)?;
            #[cfg(not(target_os = "android"))]
            let (library, location) = library_location::LibraryLocation::start(
                app.path().app_data_dir()?, override_path.clone(),
            ).map_err(std::io::Error::other)?;
            app.manage(soundfont_slots::SoundFontSlots::load(location.current_path(), location.is_read_only()));
            app.manage(location);
            app.manage(Mutex::new(library));
            app.manage(platform::tray::DesktopTray::load(
                override_path.as_deref().unwrap_or(&config).to_path_buf(),
            ));
            if let Err(error) = platform::setup(app.handle()) {
                eprintln!("系统托盘未启用：{error}");
            }
            Ok(())
        })
        .on_window_event(|window, event| {
            if matches!(event, tauri::WindowEvent::Destroyed)
                && let Some(lan) = window.try_state::<lan_commands::LanCommands>()
            {
                lan.stop();
            }
            if matches!(event, tauri::WindowEvent::Destroyed)
                && let Some(nearby) = window.try_state::<lan_nearby_commands::NearbyCommands>()
            {
                nearby.stop();
            }
            platform::on_window_event(window, event);
        })
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_fs::init())
        .invoke_handler(tauri::generate_handler![
            platform::platform_capabilities,
            platform::android_pause_for_background,
            platform::android_attach_bridge,
            platform::android_incoming,
            platform::android_import_incoming,
            platform::android_share_pack,
            platform::android_microphone,
            platform::android_local_network,
            platform::android_lan_multicast,
            platform::android_scan_lan_code,
            platform::android_scan_share_code,
            platform::android_local_network_status,
            lan_nearby_commands::nearby_start,
            lan_nearby_commands::nearby_rename,
            lan_nearby_commands::nearby_stop,
            lan_nearby_commands::nearby_status,
            lan_nearby_commands::nearby_list,
            lan_nearby_commands::nearby_connect,
            lan_nearby_commands::nearby_send_items,
            lan_nearby_commands::nearby_send,
            lan_nearby_commands::nearby_verify,
            lan_nearby_commands::nearby_decide,
            lan_nearby_commands::nearby_decide_batch,
            lan_nearby_commands::nearby_abort_item,
            lan_nearby_commands::nearby_disconnect,
            lan_nearby_commands::nearby_cancel,
            lan_commands::lan_interfaces,
            lan_commands::lan_start,
            lan_commands::lan_poll,
            lan_commands::lan_stop,
            lan_commands::lan_discover,
            lan_commands::lan_send,
            lan_commands::lan_decide,
            platform::android_read_clipboard,
            platform::android_audio_focus,
            platform::android_update_manifest,
            platform::open_android_update,
            platform::android_set_system_bars,
            import_score,
            platform::file_open::pending_platform_open,
            platform::file_open::dismiss_platform_open,
            import_platform_open,
            decode_share_v1,
            decode_share_v2,
            share_gzip::compress_share_gzip,
            share_gzip::decompress_share_gzip,
            append_ai_score,
            ai_arrangement_source,
            theory_chord_shapes,
            score_chord_voicings,
            backing::audition_score_chord,
            backing::audition_theory_notes,
            backing::stop_theory_audition,
            backing::render_soundfont_notes,
            soundfont_slots::studio_tone_status,
            soundfont_slots::set_studio_tone,
            soundfont_slots::soundfont_sources,
            soundfont_slots::import_soundfont,
            soundfont_slots::import_soundfont_upload,
            soundfont_slots::reset_soundfont,
            backing::audition_score_progression,
            backing::set_score_audition_volume,
            set_score_chord_presentation,
            theory_identify_chord,
            create_score,
            edit_score_details,
            edit_score_header,
            set_score_column_mode,
            duplicate_library_score,
            delete_library_score,
            import_lyrics,
            attach_backing,
            detach_backing,
            bind_deck_track,
            save_practice_settings,
            move_chord,
            edit_chord,
            add_score_palette_chord,
            remove_score_palette_chord,
            optimize_score_voicings,
            edit_lyric,
            edit_lyric_structure,
            preview_lyric_structure,
            align_stacked_lyrics,
            edit_tab,
            backing::begin_tab_preview,
            start_tab_preview,
            tab_midi_steps,
            lyric_midi_pitches,
            backing::stop_tab_preview,
            backing::tab_preview_status,
            backing::update_tab_editor_loop,
            platform::pending_windows_exit,
            platform::finish_windows_exit,
            platform::tray_menu_state,
            platform::tray_menu_action,
            platform::tray::desktop_tray_status,
            platform::set_practice_fullscreen,
            platform::open_external_url,
            platform::tray::set_close_to_tray,
            backing::metronome_status,
            backing::release_score_metronome,
            backing::start_metronome,
            backing::stop_metronome,
            backing::set_metronome_volume,
            transpose_score,
            apply_capo_recommendation,
            move_score_history,
            export_score,
            export_practice_pack,
            search_library,
            list_library_categories,
            create_library_category,
            change_library_category,
            set_score_favorite,
            open_library_score,
            peek_library_score_meta,
            rehearsal_song_titles,
            peek_library_scores,
            import_legacy_library,
            import_legacy_backing,
            detect_legacy_wpf_library,
            migrate_legacy_wpf_directory,
            read_legacy_theory_notes,
            read_legacy_drill_log,
            add_real_song_track,
            list_real_song_tracks,
            read_real_song_audio,
            store_real_song_settings,
            remove_real_song_track,
            load_drill_progress,
            merge_drill_progress,
            load_theory_notebook,
            save_theory_notebook,
            merge_theory_notebook,
            list_library_custom_chords,
            save_library_custom_chord,
            save_library_fingering_suggestion,
            remove_library_custom_chord,
            library_location::library_location,
            library_location::schedule_library_directory,
            library_location::open_library_directory,
            library_location::library_storage_stats,
            preview_media_cleanup,
            cleanup_unused_media,
            list_library_snapshots,
            create_library_snapshot,
            restore_library_snapshot,
            export_library_backup,
            restore_library_backup,
            #[cfg(not(any(target_os = "android", target_os = "ios")))]
            export_library_backup_to_path,
            #[cfg(not(any(target_os = "android", target_os = "ios")))]
            restore_library_backup_from_path,
            print_pdf::render_pdf,
            backing::begin_backing,
            backing::start_backing,
            backing::warmup_audio_output,
            backing::set_backing_volume,
            backing::set_backing_click_gain,
            backing::pause_backing,
            backing::stop_backing,
            backing::seek_backing,
            backing::backing_duration,
            backing::preview_backing_guide,
            backing::backing_position
        ])
        .build(tauri::generate_context!())
        .expect("could not start StringNote");
    application.run(platform::on_run_event);
}

#[tauri::command(async)]
fn list_library_custom_chords(
    library: State<'_, Mutex<Library>>,
) -> Result<Vec<LibraryCustomChord>, String> {
    library
        .lock()
        .map_err(|error| error.to_string())?
        .custom_chords()
        .map_err(|error| error.to_string())
}

#[tauri::command(async)]
fn save_library_custom_chord(
    library: State<'_, Mutex<Library>>,
    entry: LibraryCustomChord,
) -> Result<Vec<LibraryCustomChord>, String> {
    library
        .lock()
        .map_err(|error| error.to_string())?
        .upsert_custom_chord(entry)
        .map_err(|error| error.to_string())
}

#[tauri::command(async)]
fn save_library_fingering_suggestion(
    library: State<'_, Mutex<Library>>,
    entry: LibraryCustomChord,
) -> Result<Vec<LibraryCustomChord>, String> {
    library
        .lock()
        .map_err(|error| error.to_string())?
        .add_custom_fingering_suggestion(entry)
        .map_err(|error| error.to_string())
}

#[tauri::command(async)]
fn remove_library_custom_chord(
    library: State<'_, Mutex<Library>>,
    key: String,
    name: String,
) -> Result<Vec<LibraryCustomChord>, String> {
    library
        .lock()
        .map_err(|error| error.to_string())?
        .remove_custom_chord(&key, &name)
        .map_err(|error| error.to_string())
}

fn default_legacy_wpf_dir() -> Option<PathBuf> {
    std::env::var_os("LOCALAPPDATA").map(|base| PathBuf::from(base).join("Xianpu"))
}

#[tauri::command(async)]
fn detect_legacy_wpf_library() -> Option<LegacyLibraryDetection> {
    let default_dir = default_legacy_wpf_dir()?;
    detect_legacy_wpf_library_in(&default_dir)
}

#[tauri::command(async)]
fn migrate_legacy_wpf_directory(
    window: tauri::WebviewWindow,
    library: State<'_, Mutex<Library>>,
    directory: String,
) -> Result<LegacyMigrationReport, String> {
    let source = PathBuf::from(directory.trim());
    let default_dir = default_legacy_wpf_dir();
    {
        let detected = default_dir
            .as_deref()
            .and_then(detect_legacy_wpf_library_in)
            .and_then(|info| std::fs::canonicalize(PathBuf::from(info.directory)).ok());
        let matches_detected = detected.is_some()
            && std::fs::canonicalize(&source).ok().as_ref() == detected.as_ref();
        if !matches_detected {
            check_dialog_path(&window, &source, "请先通过系统文件夹选择器选择旧版曲库目录。")?;
        }
    }
    let duration_for = |bytes: &[u8]| {
        stringnote_audio::Track::decode(Arc::from(bytes))
            .ok()
            .map(|track| track.duration())
    };
    let prepared = stringnote_library::prepare_legacy_directory_migration(
        &source,
        default_dir.as_deref(),
        duration_for,
    )
    .map_err(|error| error.to_string())?;
    let report = library
        .lock()
        .map_err(|error| error.to_string())?
        .apply_prepared_legacy_migration(prepared, duration_for)
        .map_err(|error| error.to_string())?;
    Ok(report)
}

#[tauri::command(async)]
fn decode_share_v1(request: Request<'_>) -> Result<Score, String> {
    let bytes = upload(&request, 256 * 1024)?;
    stringnote_score::decode_legacy_share_v1(&bytes).map_err(|error| error.to_string())
}

#[tauri::command(async)]
fn decode_share_v2(request: Request<'_>) -> Result<Score, String> {
    let bytes = upload(&request, 256 * 1024)?;
    stringnote_score::decode_legacy_share_v2(&bytes).map_err(|error| error.to_string())
}
