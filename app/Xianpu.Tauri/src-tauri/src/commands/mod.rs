pub(crate) mod backing_bind;
#[cfg(test)]
mod ipc_contract_tests;
#[cfg(test)]
mod p17_tests;
#[cfg(test)]
mod p22_flow_tests;
pub(crate) mod library;
pub(crate) mod migration_share;
pub(crate) mod score;
pub(crate) mod theory;

use crate::backing::{BackingInfo, BackingState};
use serde::{Deserialize, Serialize};
use std::{
    fmt,
    io::{Cursor, Read},
    path::Path,
    sync::{Arc, Mutex},
};
use stringnote_library::{Entry, HistoryState, Library, ScoreNotFoundError, ScoreState};
use stringnote_score::{PracticePack, Score, decode_json, decode_score_file};
use tauri::ipc::{InvokeBody, Request};

pub(crate) const MAX_IMPORT_BYTES: usize = 64 * 1024 * 1024;
pub(crate) const STALE_ACTIVATION_ERROR: &str = "曲谱切换请求已过期。";

/// Structured error category for Rust command flows.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum CommandErrorKind {
    ScoreNotFound,
    VersionConflict,
    Cancelled,
    FileError,
    DeviceUnavailable,
    Validation,
    Internal,
}

/// Stable machine-readable IPC error code serialized to the frontend.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub(crate) enum IpcErrorCode {
    ScoreNotFound,
    StaleActivation,
    Cancelled,
    VersionConflict,
    FileError,
    DeviceUnavailable,
    Validation,
    RestoreRejected,
    Internal,
}

/// Structured IPC failure payload `{ code, message }` returned by migrated Tauri commands.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub(crate) struct IpcCommandError {
    pub(crate) code: IpcErrorCode,
    pub(crate) message: String,
}

impl IpcCommandError {
    pub(crate) fn new(code: IpcErrorCode, message: impl Into<String>) -> Self {
        Self {
            code,
            message: message.into(),
        }
    }
}

impl fmt::Display for IpcCommandError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.message)
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct CommandError {
    kind: CommandErrorKind,
    code: IpcErrorCode,
    message: String,
}

impl CommandErrorKind {
    fn default_code(self) -> IpcErrorCode {
        match self {
            Self::ScoreNotFound => IpcErrorCode::ScoreNotFound,
            Self::VersionConflict => IpcErrorCode::VersionConflict,
            Self::Cancelled => IpcErrorCode::Cancelled,
            Self::FileError => IpcErrorCode::FileError,
            Self::DeviceUnavailable => IpcErrorCode::DeviceUnavailable,
            Self::Validation => IpcErrorCode::Validation,
            Self::Internal => IpcErrorCode::Internal,
        }
    }
}

impl CommandError {
    pub(crate) fn new(kind: CommandErrorKind, message: impl Into<String>) -> Self {
        Self {
            kind,
            code: kind.default_code(),
            message: message.into(),
        }
    }

    pub(crate) fn score_not_found(message: impl Into<String>) -> Self {
        Self {
            kind: CommandErrorKind::ScoreNotFound,
            code: IpcErrorCode::ScoreNotFound,
            message: message.into(),
        }
    }

    pub(crate) fn stale_activation(message: impl Into<String>) -> Self {
        Self {
            kind: CommandErrorKind::Cancelled,
            code: IpcErrorCode::StaleActivation,
            message: message.into(),
        }
    }

    pub(crate) fn version_conflict(message: impl Into<String>) -> Self {
        Self::new(CommandErrorKind::VersionConflict, message)
    }

    #[cfg(test)]
    pub(crate) fn cancelled(message: impl Into<String>) -> Self {
        Self::new(CommandErrorKind::Cancelled, message)
    }

    pub(crate) fn file_error(message: impl Into<String>) -> Self {
        Self::new(CommandErrorKind::FileError, message)
    }

    pub(crate) fn validation(message: impl Into<String>) -> Self {
        Self::new(CommandErrorKind::Validation, message)
    }

    pub(crate) fn restore_rejected(message: impl Into<String>) -> IpcCommandError {
        IpcCommandError::new(IpcErrorCode::RestoreRejected, message)
    }

    /// Preserve typed domain errors (such as `ScoreNotFoundError`) directly without text parsing.
    pub(crate) fn from_boxed_error(error: Box<dyn std::error::Error + Send + Sync>) -> Self {
        if error.is::<ScoreNotFoundError>() {
            return Self::score_not_found(error.to_string());
        }
        Self::from_message(error.to_string())
    }

    pub(crate) fn from_message(message: impl Into<String>) -> Self {
        let message = message.into();
        let kind = classify_command_error(&message);
        let code = if message.contains(STALE_ACTIVATION_ERROR) {
            IpcErrorCode::StaleActivation
        } else {
            kind.default_code()
        };
        Self {
            kind,
            code,
            message,
        }
    }

    pub(crate) fn from_io(error: std::io::Error) -> Self {
        Self::file_error(error.to_string())
    }

    pub(crate) fn kind(&self) -> CommandErrorKind {
        self.kind
    }

    #[cfg(test)]
    pub(crate) fn code(&self) -> IpcErrorCode {
        self.code
    }

    #[cfg(test)]
    pub(crate) fn message(&self) -> &str {
        &self.message
    }
}

impl fmt::Display for CommandError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.message)
    }
}

impl From<CommandError> for String {
    fn from(error: CommandError) -> Self {
        error.message
    }
}

impl From<CommandError> for IpcCommandError {
    fn from(error: CommandError) -> Self {
        Self::new(error.code, error.message)
    }
}

pub(crate) trait IntoCommandError {
    fn into_command_error(self) -> CommandError;
}

impl IntoCommandError for Box<dyn std::error::Error + Send + Sync> {
    fn into_command_error(self) -> CommandError {
        CommandError::from_boxed_error(self)
    }
}

impl IntoCommandError for CommandError {
    fn into_command_error(self) -> CommandError {
        self
    }
}

impl IntoCommandError for String {
    fn into_command_error(self) -> CommandError {
        CommandError::from_message(self)
    }
}

impl IntoCommandError for &str {
    fn into_command_error(self) -> CommandError {
        CommandError::from_message(self)
    }
}

pub(crate) fn classify_command_error(message: &str) -> CommandErrorKind {
    let lower = message.to_ascii_lowercase();
    if message.contains(STALE_ACTIVATION_ERROR)
        || message.contains(crate::backing::coordinator::PLAYBACK_CANCELLED)
        || message.contains("已过期")
        || message.contains("已取消")
        || message.contains("播放已替换")
    {
        return CommandErrorKind::Cancelled;
    }
    if message.contains("曲谱已更新")
        || message.contains("曲谱刚刚更新")
        || message.contains("请重新打开")
        || message.contains("请刷新曲库")
        || message.contains("版本无效")
    {
        return CommandErrorKind::VersionConflict;
    }
    if message.contains("音频输出")
        || message.contains("输出设备")
        || message.contains("音频设备")
        || message.contains("声卡")
        || message.contains("麦克风")
        || message.contains("没有可用的音频")
        || lower.contains("no output device")
        || lower.contains("audio device")
        || lower.contains("stream error")
    {
        return CommandErrorKind::DeviceUnavailable;
    }
    if message.contains("找不到")
        || message.contains("文件缺失")
        || message.contains("文件损坏")
        || message.contains("内容已损坏")
        || message.contains("只读")
        || message.contains("没有权限")
        || message.contains("无法读取")
        || message.contains("无法写入")
        || message.contains("系统文件选择器")
        || lower.contains("os error")
        || lower.contains("permission denied")
        || lower.contains("no such file")
    {
        return CommandErrorKind::FileError;
    }
    if message.contains("请选择")
        || message.contains("请输入")
        || message.contains("缺少")
        || message.contains("无效")
        || message.contains("不能超过")
        || message.contains("须在")
        || message.contains("不一致")
        || message.contains("无法播放")
        || message.contains("没有伴奏")
        || message.contains("没有可解除")
        || message.contains("不是弦笺")
        || message.contains("已存在")
        || message.contains("已保留")
    {
        return CommandErrorKind::Validation;
    }
    CommandErrorKind::Internal
}

/// Acquire `Mutex<Library>` for a single DB operation, release it immediately upon return,
/// and preserve typed domain errors (e.g. `ScoreNotFoundError`) in `CommandError`.
///
/// Callers must never acquire `BackingState` or perform slow audio/file I/O inside `f`.
pub(crate) fn with_library<T, E: IntoCommandError>(
    library: &Mutex<Library>,
    f: impl FnOnce(&mut Library) -> Result<T, E>,
) -> Result<T, CommandError> {
    let mut guard = library
        .lock()
        .map_err(|error| CommandError::new(CommandErrorKind::Internal, error.to_string()))?;
    f(&mut guard).map_err(IntoCommandError::into_command_error)
}

pub(crate) fn edit_score_in_library(
    library: &Mutex<Library>,
    id: &str,
    revision: i64,
    apply: impl FnOnce(&mut Score) -> Result<(), &'static str>,
) -> Result<ScoreState, CommandError> {
    with_library(library, |lib| lib.edit(id, revision, apply))
}

/// Export a revision-checked score JSON under a short `Mutex<Library>` critical section,
/// then decode the JSON outside the lock.
pub(crate) fn load_decoded_score(
    library: &Mutex<Library>,
    id: &str,
    revision: i64,
) -> Result<Score, CommandError> {
    let json = with_library(library, |lib| lib.export_score(id, revision))?;
    decode_json(json.as_bytes()).map_err(|error| CommandError::from_message(error.to_string()))
}

/// Load a revision-checked score entry for archive export/sharing:
/// reads SQLite metadata under a short `Mutex<Library>` lock, verifies revision,
/// releases `Mutex<Library>`, and only then reads any attached audio file from disk.
pub(crate) fn load_practice_pack_for_export(
    library: &Mutex<Library>,
    id: &str,
    revision: i64,
) -> Result<Entry, CommandError> {
    let mut entry = with_library(library, |lib| lib.load_for_playback(id))?;
    if entry.revision != revision {
        return Err(CommandError::version_conflict("曲谱已更新，请重新打开。"));
    }
    if let Some(path) = entry.audio_path.as_ref() {
        if !path.is_file() {
            return Err(CommandError::file_error("伴奏文件缺失。"));
        }
        let audio = std::fs::read(path).map_err(CommandError::from_io)?;
        entry.pack.audio = Some(audio);
    }
    Ok(entry)
}

/// Split a `NUL`-delimited binary IPC payload into `(header_bytes, body_bytes)`.
pub(crate) fn split_nul_framed_payload<'a>(
    payload: &'a [u8],
    header_limit: Option<usize>,
    missing_header_message: &str,
) -> Result<(&'a [u8], &'a [u8]), CommandError> {
    let search_slice = match header_limit {
        Some(limit) => &payload[..payload.len().min(limit)],
        None => payload,
    };
    let separator = search_slice
        .iter()
        .position(|&byte| byte == 0)
        .ok_or_else(|| CommandError::validation(missing_header_message))?;
    Ok((&payload[..separator], &payload[separator + 1..]))
}

/// Read, validate, decode, persist, and activate a score or practice pack from a local file path.
///
/// File I/O and audio decode validation run strictly outside `Mutex<Library>` and `BackingState`.
pub(crate) fn import_score_file_from_path(
    path: &Path,
    library: &Mutex<Library>,
    backing: &BackingState,
    activation_seq: Option<u64>,
) -> Result<ImportedScore, CommandError> {
    if !path.is_file() {
        return Err(CommandError::file_error("找不到要打开的曲谱或练琴包。"));
    }
    let file = std::fs::File::open(path).map_err(CommandError::from_io)?;
    let mut bytes = Vec::new();
    file.take(MAX_IMPORT_BYTES as u64 + 1)
        .read_to_end(&mut bytes)
        .map_err(CommandError::from_io)?;
    if bytes.is_empty() || bytes.len() > MAX_IMPORT_BYTES {
        return Err(CommandError::validation("请选择 64 MiB 以内的非空曲谱或练琴包。"));
    }
    let name = path
        .file_name()
        .unwrap_or_default()
        .to_string_lossy()
        .to_ascii_lowercase();
    if (name.ends_with(".xianpu.zip") || name.ends_with(".xianpupack")) != bytes.starts_with(b"PK") {
        return Err(CommandError::validation("文件内容与曲谱或练琴包的后缀不一致。"));
    }
    let pack = decode_imported_score(&bytes).map_err(CommandError::from_message)?;
    store_import_with_seq(pack, library, backing, activation_seq)
        .map_err(CommandError::from_message)
}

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
    // Decode/playability validation runs strictly before acquiring Mutex<Library>.
    validate_practice_pack_audio(&pack)?;
    let entry = with_library(library, |lib| lib.import(pack))?;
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
