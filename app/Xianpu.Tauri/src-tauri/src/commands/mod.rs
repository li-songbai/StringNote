pub(crate) mod backing_bind;
#[cfg(test)]
mod ipc_contract_tests;
pub(crate) mod library;
pub(crate) mod migration_share;
pub(crate) mod score;
pub(crate) mod theory;

use crate::backing::{BackingInfo, BackingState};
use serde::Serialize;
use std::{
    io::Cursor,
    sync::{Arc, Mutex},
};
use stringnote_library::{Entry, HistoryState, Library};
use stringnote_score::{PracticePack, Score, decode_score_file};
use tauri::ipc::{InvokeBody, Request};

pub(crate) const MAX_IMPORT_BYTES: usize = 64 * 1024 * 1024;
pub(crate) const STALE_ACTIVATION_ERROR: &str = "曲谱切换请求已过期。";

#[derive(Serialize)]
pub(crate) struct ImportedScore {
    pub(crate) id: String,
    pub(crate) revision: i64,
    pub(crate) score: Score,
    pub(crate) history: HistoryState,
    pub(crate) backing: Option<BackingInfo>,
    pub(crate) activated: bool,
}

#[cfg(test)]
pub(crate) fn activate(entry: Entry, backing: &BackingState) -> Result<ImportedScore, String> {
    activate_with_seq(entry, backing, None)
}

pub(crate) fn activate_with_seq(
    entry: Entry,
    backing: &BackingState,
    activation_seq: Option<u64>,
) -> Result<ImportedScore, String> {
    let (backing_info, activated) = backing.activate_with_seq(
        entry.id.clone(),
        entry.audio_path,
        entry.pack.backing,
        activation_seq,
    )?;
    Ok(ImportedScore {
        id: entry.id,
        revision: entry.revision,
        score: entry.pack.score,
        history: entry.history,
        backing: backing_info,
        activated,
    })
}

pub(crate) fn refresh_active(
    entry: Entry,
    backing: &BackingState,
) -> Result<ImportedScore, String> {
    let (backing_info, activated) =
        backing.refresh_if_score(&entry.id, entry.audio_path, entry.pack.backing)?;
    Ok(ImportedScore {
        id: entry.id,
        revision: entry.revision,
        score: entry.pack.score,
        history: entry.history,
        backing: backing_info,
        activated,
    })
}

pub(crate) fn activation_seq_header(request: &Request<'_>) -> Result<Option<u64>, String> {
    let Some(raw) = request.headers().get("x-activation-seq") else {
        return Ok(None);
    };
    let text = raw
        .to_str()
        .map_err(|_| "曲谱切换序号无效。".to_string())?
        .trim();
    if text.is_empty() {
        return Ok(None);
    }
    text.parse::<u64>()
        .map(Some)
        .map_err(|_| "曲谱切换序号无效。".to_string())
}

pub(crate) fn upload<'a>(
    request: &'a Request<'_>,
    limit: usize,
) -> Result<std::borrow::Cow<'a, [u8]>, String> {
    upload_body(request.body(), limit)
}

pub(super) fn upload_body(body: &InvokeBody, limit: usize) -> Result<std::borrow::Cow<'_, [u8]>, String> {
    use std::borrow::Cow;
    let limit_error = || format!("请选择 {} MiB 以内的非空文件。", limit / (1024 * 1024));
    let bytes: Cow<'_, [u8]> = match body {
        InvokeBody::Raw(bytes) => Cow::Borrowed(bytes),
        // Android Wry uses postMessage, so typed arrays arrive as JSON, not Raw.
        #[cfg(any(target_os = "android", test))]
        InvokeBody::Json(value) => {
            use base64::{Engine as _, engine::general_purpose::STANDARD};
            if let Some(encoded) = value.get("binaryBase64").and_then(serde_json::Value::as_str) {
                if encoded.is_empty() || encoded.len() > limit.div_ceil(3) * 4 {
                    return Err(limit_error());
                }
                Cow::Owned(
                    STANDARD
                        .decode(encoded)
                        .map_err(|_| "导入数据传输有误，请重新选择或复制。".to_string())?,
                )
            } else if let Some(list) = value.as_array() {
                if list.is_empty() || list.len() > limit {
                    return Err(limit_error());
                }
                let bytes = list
                    .iter()
                    .map(|value| value.as_u64().and_then(|n| u8::try_from(n).ok()))
                    .collect::<Option<Vec<_>>>()
                    .ok_or("导入数据格式无效。")?;
                Cow::Owned(bytes)
            } else {
                return Err("没有收到要导入的数据，请重新选择或粘贴。".into());
            }
        }
        #[cfg(not(any(target_os = "android", test)))]
        InvokeBody::Json(_) => return Err("没有收到要导入的数据，请重新选择或粘贴。".into()),
    };
    if bytes.is_empty() || bytes.len() > limit {
        return Err(limit_error());
    }
    Ok(bytes)
}

pub(crate) fn decode_imported_score(bytes: &[u8]) -> Result<PracticePack, String> {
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

pub(crate) fn validate_playable_backing(audio: &[u8]) -> Result<(), String> {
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

pub(crate) fn store_import_with_seq(
    pack: PracticePack,
    library: &Mutex<Library>,
    backing: &BackingState,
    activation_seq: Option<u64>,
) -> Result<ImportedScore, String> {
    validate_practice_pack_audio(&pack)?;
    let entry = library
        .lock()
        .map_err(|error| error.to_string())?
        .import(pack)
        .map_err(|error| error.to_string())?;
    activate_with_seq(entry, backing, activation_seq)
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

#[cfg(test)]
mod upload_tests {
    use super::*;
    #[test]
    fn accepts_android_ipc_and_preserves_exact_bytes() {
        let expected = [88, 80, 130, 0, 255];
        for body in [
            InvokeBody::Raw(expected.to_vec()),
            InvokeBody::Json(serde_json::json!(expected)),
            InvokeBody::Json(serde_json::json!({"binaryBase64":"WFCCAP8="})),
        ] {
            assert_eq!(upload_body(&body, 5).unwrap().as_ref(), expected);
            assert!(upload_body(&body, 4).is_err());
        }
        for value in [
            serde_json::json!([256]),
            serde_json::json!([-1]),
            serde_json::json!([1.5]),
            serde_json::json!([]),
            serde_json::json!({"binaryBase64":"%%%%"}),
            serde_json::json!({}),
        ] {
            assert!(upload_body(&InvokeBody::Json(value), 1024).is_err());
        }
    }
}
