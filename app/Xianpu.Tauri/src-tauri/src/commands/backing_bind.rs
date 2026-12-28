use super::{
    ImportedScore, MAX_IMPORT_BYTES, activate_with_seq, activation_seq_header, refresh_active,
    upload, validate_playable_backing,
};
use crate::backing::{BackingInfo, BackingState};
use serde::Deserialize;
use std::sync::{Arc, Mutex};
use stringnote_library::{DeckBackingSettings, Library};
use tauri::{State, ipc::Request};

#[tauri::command(async)]
pub(crate) fn attach_backing(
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
    refresh_active(entry, &state)
}

#[tauri::command(async)]
pub(crate) fn detach_backing(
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
    refresh_active(entry, &state)
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct DeckBridgeUpload {
    pub(super) filename: String,
    pub(super) target: Option<DeckBridgeTarget>,
    pub(super) loop_range: Option<(f64, f64)>,
    pub(super) speed: Option<f64>,
    pub(super) tonic: Option<u8>,
    pub(super) minor: bool,
}

#[derive(Deserialize)]
pub(super) struct DeckBridgeTarget {
    pub(super) id: String,
    pub(super) revision: i64,
}

#[tauri::command(async)]
pub(crate) fn bind_deck_track(
    request: Request<'_>,
    state: State<'_, BackingState>,
    library: State<'_, Mutex<Library>>,
) -> Result<ImportedScore, String> {
    const HEADER_LIMIT: usize = 4096;
    let activation_seq = activation_seq_header(&request)?;
    let payload = upload(&request, MAX_IMPORT_BYTES + HEADER_LIMIT)?;
    let separator = payload
        .iter()
        .take(HEADER_LIMIT)
        .position(|&byte| byte == 0)
        .ok_or("真歌导入请求缺少曲目信息。")?;
    let header: DeckBridgeUpload =
        serde_json::from_slice(&payload[..separator]).map_err(|error| error.to_string())?;
    let audio = &payload[separator + 1..];
    if audio.is_empty() || audio.len() > MAX_IMPORT_BYTES {
        return Err("请选择 64 MiB 以内的非空音频。".into());
    }
    let duration = stringnote_audio::Track::decode(Arc::from(audio))?.duration();
    let loop_range = header
        .loop_range
        .map(|(a, b)| {
            if !a.is_finite()
                || !b.is_finite()
                || a < 0.0
                || b > duration + 0.1
                || b.min(duration) - a < 0.1
            {
                Err("A–B 超出该伴奏时长，请在真歌页重设循环。")
            } else {
                Ok((a, b.min(duration)))
            }
        })
        .transpose()?;
    let settings = DeckBackingSettings {
        loop_range,
        speed: header.speed,
        tonic: header.tonic,
        minor: header.minor,
    };
    let target = header
        .target
        .as_ref()
        .map(|target| (target.id.as_str(), target.revision));
    let entry = library
        .lock()
        .map_err(|error| error.to_string())?
        .bind_deck_track(target, &header.filename, audio.to_vec(), settings)
        .map_err(|error| error.to_string())?;
    if target.is_some() {
        refresh_active(entry, &state)
    } else {
        activate_with_seq(entry, &state, activation_seq)
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct SavePracticeSettingsRequest {
    pub(super) id: String,
    pub(super) revision: i64,
    pub(super) bpm: i32,
    pub(super) sync_offset: f64,
    pub(super) loop_range: Option<(f64, f64)>,
    pub(super) speed_ratio: Option<f64>,
}

#[tauri::command(async)]
pub(crate) fn save_practice_settings(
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
