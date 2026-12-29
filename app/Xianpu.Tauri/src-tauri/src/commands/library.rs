use super::{
    CommandError, CommandErrorKind, ImportedScore, IpcCommandError, STALE_ACTIVATION_ERROR,
    activate_with_seq, activation_seq_header, upload, with_library,
};
#[cfg(not(any(target_os = "android", target_os = "ios")))]
use super::check_dialog_path;
use crate::backing::BackingState;
use serde::Serialize;
#[cfg(any(not(any(target_os = "android", target_os = "ios")), test))]
use std::path::Path;
#[cfg(not(any(target_os = "android", target_os = "ios")))]
use std::path::PathBuf;
use std::sync::Mutex;
use stringnote_library::{BackupSummary, Library, Summary};
use stringnote_score::Score;
use tauri::{State, ipc::Request};

#[tauri::command(async)]
pub(crate) fn peek_library_scores(
    library: State<'_, Mutex<Library>>,
    limit: Option<usize>,
) -> Result<Vec<Score>, String> {
    Ok(with_library(&library, |lib| {
        lib.recent_scores_for_listening(limit.unwrap_or(16))
    })?)
}

#[tauri::command(async)]
pub(crate) fn list_library_categories(
    library: State<'_, Mutex<Library>>,
) -> Result<Vec<stringnote_library::CategoryCount>, String> {
    Ok(with_library(&library, |lib| lib.category_counts())?)
}

#[tauri::command(async)]
pub(crate) fn create_library_category(
    library: State<'_, Mutex<Library>>,
    label: &str,
) -> Result<(), String> {
    Ok(with_library(&library, |lib| lib.create_category(label))?)
}

#[tauri::command(async)]
pub(crate) fn change_library_category(
    library: State<'_, Mutex<Library>>,
    source: &str,
    rename_to: Option<&str>,
    current_id: Option<&str>,
) -> Result<stringnote_library::CategoryChange, String> {
    Ok(with_library(&library, |lib| {
        lib.change_category(source, rename_to, current_id)
    })?)
}

#[tauri::command(async)]
pub(crate) fn search_library(
    library: State<'_, Mutex<Library>>,
    query: &str,
    favorites_only: Option<bool>,
    backing_only: Option<bool>,
    category: Option<&str>,
    sort: Option<stringnote_library::LibrarySort>,
) -> Result<Vec<Summary>, String> {
    Ok(with_library(&library, |lib| {
        lib.search_with_options(
            query,
            favorites_only.unwrap_or(false),
            backing_only.unwrap_or(false),
            category,
            sort.unwrap_or_default(),
        )
    })?)
}

#[tauri::command(async)]
pub(crate) fn library_song_navigation(
    library: State<'_, Mutex<Library>>,
    current_id: Option<&str>,
    query: &str,
    favorites_only: Option<bool>,
    backing_only: Option<bool>,
    category: Option<&str>,
    sort: Option<stringnote_library::LibrarySort>,
) -> Result<stringnote_library::SongNavigation, String> {
    Ok(with_library(&library, |lib| {
        lib.song_navigation(
            current_id,
            query,
            favorites_only.unwrap_or(false),
            backing_only.unwrap_or(false),
            category,
            sort.unwrap_or_default(),
        )
    })?)
}

#[tauri::command(async)]
pub(crate) fn peek_library_score_meta(
    library: State<'_, Mutex<Library>>,
    id: &str,
) -> Result<stringnote_library::ScoreMeta, String> {
    Ok(with_library(&library, |lib| lib.score_meta(id))?)
}

#[tauri::command(async)]
pub(crate) fn rehearsal_song_titles(
    library: State<'_, Mutex<Library>>,
    ids: Vec<String>,
) -> Result<Vec<(String, String)>, String> {
    Ok(with_library(&library, |lib| lib.rehearsal_song_titles(&ids))?)
}

pub(crate) fn open_score_with_seq(
    library: &Mutex<Library>,
    state: &BackingState,
    id: &str,
    activation_seq: Option<u64>,
) -> Result<ImportedScore, IpcCommandError> {
    if state
        .is_activation_stale(activation_seq)
        .map_err(|msg| IpcCommandError::from(CommandError::from_message(msg)))?
    {
        return Err(CommandError::stale_activation(STALE_ACTIVATION_ERROR).into());
    }
    // Lock order: check/release BackingState -> read/release Library -> activate on BackingState.
    let entry = with_library(library, |lib| lib.load_for_playback(id))?;
    activate_with_seq(entry, state, activation_seq)
        .map_err(|msg| IpcCommandError::from(CommandError::from_message(msg)))
}

#[tauri::command(async)]
pub(crate) fn open_library_score(
    library: State<'_, Mutex<Library>>,
    state: State<'_, BackingState>,
    id: &str,
    activation_seq: Option<u64>,
) -> Result<ImportedScore, IpcCommandError> {
    open_score_with_seq(&library, &state, id, activation_seq)
}

#[tauri::command(async)]
pub(crate) fn preview_media_cleanup(
    library: State<'_, Mutex<Library>>,
) -> Result<stringnote_library::MediaCleanupPreview, String> {
    Ok(with_library(&library, |lib| lib.preview_media_cleanup())?)
}

#[tauri::command(async)]
pub(crate) fn cleanup_unused_media(
    library: State<'_, Mutex<Library>>,
    token: &str,
) -> Result<stringnote_library::MediaCleanupResult, String> {
    Ok(with_library(&library, |lib| lib.cleanup_unused_media(token))?)
}

#[tauri::command(async)]
pub(crate) fn list_library_snapshots(
    library: State<'_, Mutex<Library>>,
) -> Result<Vec<stringnote_library::LibrarySnapshot>, String> {
    Ok(with_library(&library, |lib| lib.list_snapshots())?)
}

#[tauri::command(async)]
pub(crate) fn create_library_snapshot(
    library: State<'_, Mutex<Library>>,
    manual: bool,
) -> Result<Option<stringnote_library::LibrarySnapshot>, String> {
    Ok(with_library(&library, |lib| {
        if manual {
            lib.create_manual_snapshot().map(Some)
        } else {
            lib.maybe_create_auto_snapshot()
        }
    })?)
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct LibraryRestoreSnapshotResult {
    pub(crate) committed: bool,
    pub(crate) playback_cleared: bool,
    pub(crate) playback_cleanup_warning: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct LibraryRestoreBackupResult {
    pub(crate) committed: bool,
    pub(crate) playback_cleared: bool,
    pub(crate) playback_cleanup_warning: Option<String>,
    #[serde(flatten)]
    pub(crate) summary: BackupSummary,
}

fn finalize_playback_after_restore(clear_result: Result<(), String>) -> (bool, Option<String>) {
    match clear_result {
        Ok(()) => (true, None),
        Err(error) => {
            let classified = CommandError::from_message(error);
            if classified.kind() == CommandErrorKind::Cancelled {
                (true, None)
            } else {
                let warning = format!("曲库已恢复，但清理旧播放状态失败：{classified}");
                eprintln!("{warning}");
                (false, Some(warning))
            }
        }
    }
}

pub(crate) fn restore_snapshot_with_cleanup(
    library: &Mutex<Library>,
    clear_playback: impl FnOnce(Option<u64>) -> Result<(), String>,
    id: &str,
    activation_seq: Option<u64>,
) -> Result<LibraryRestoreSnapshotResult, IpcCommandError> {
    with_library(library, |lib| lib.restore_snapshot(id))
        .map_err(|err| CommandError::restore_rejected(err.to_string()))?;
    let (playback_cleared, playback_cleanup_warning) =
        finalize_playback_after_restore(clear_playback(activation_seq));
    Ok(LibraryRestoreSnapshotResult {
        committed: true,
        playback_cleared,
        playback_cleanup_warning,
    })
}

pub(crate) fn restore_backup_bytes_with_cleanup(
    library: &Mutex<Library>,
    clear_playback: impl FnOnce(Option<u64>) -> Result<(), String>,
    bytes: &[u8],
    activation_seq: Option<u64>,
) -> Result<LibraryRestoreBackupResult, IpcCommandError> {
    let summary = with_library(library, |lib| lib.restore_backup(bytes))
        .map_err(|err| CommandError::restore_rejected(err.to_string()))?;
    let (playback_cleared, playback_cleanup_warning) =
        finalize_playback_after_restore(clear_playback(activation_seq));
    Ok(LibraryRestoreBackupResult {
        committed: true,
        playback_cleared,
        playback_cleanup_warning,
        summary,
    })
}

#[cfg(any(not(any(target_os = "android", target_os = "ios")), test))]
pub(crate) fn restore_backup_path_with_cleanup(
    library: &Mutex<Library>,
    clear_playback: impl FnOnce(Option<u64>) -> Result<(), String>,
    path: &Path,
    activation_seq: Option<u64>,
) -> Result<LibraryRestoreBackupResult, IpcCommandError> {
    let summary = with_library(library, |lib| lib.restore_backup_from_path(path))
        .map_err(|err| CommandError::restore_rejected(err.to_string()))?;
    let (playback_cleared, playback_cleanup_warning) =
        finalize_playback_after_restore(clear_playback(activation_seq));
    Ok(LibraryRestoreBackupResult {
        committed: true,
        playback_cleared,
        playback_cleanup_warning,
        summary,
    })
}

#[tauri::command(async)]
pub(crate) fn restore_library_snapshot(
    library: State<'_, Mutex<Library>>,
    state: State<'_, BackingState>,
    id: &str,
    activation_seq: Option<u64>,
) -> Result<LibraryRestoreSnapshotResult, IpcCommandError> {
    restore_snapshot_with_cleanup(
        &library,
        |seq| state.clear_for_library_restore(seq),
        id,
        activation_seq,
    )
}

#[tauri::command(async)]
pub(crate) fn export_library_backup(
    library: State<'_, Mutex<Library>>,
) -> Result<tauri::ipc::Response, String> {
    let bytes = with_library(&library, |lib| lib.export_backup())?;
    Ok(tauri::ipc::Response::new(bytes))
}

#[tauri::command(async)]
pub(crate) fn restore_library_backup(
    library: State<'_, Mutex<Library>>,
    state: State<'_, BackingState>,
    request: Request<'_>,
) -> Result<LibraryRestoreBackupResult, IpcCommandError> {
    let activation_seq =
        activation_seq_header(&request).map_err(CommandError::restore_rejected)?;
    let bytes = upload(&request, 512 * 1024 * 1024).map_err(CommandError::restore_rejected)?;
    restore_backup_bytes_with_cleanup(
        &library,
        |seq| state.clear_for_library_restore(seq),
        &bytes,
        activation_seq,
    )
}

#[cfg(not(any(target_os = "android", target_os = "ios")))]
fn check_backup_dialog_path(
    window: &tauri::WebviewWindow,
    path: &std::path::Path,
) -> Result<(), String> {
    check_dialog_path(window, path, "请先通过系统文件选择器选择备份文件。")
}

#[cfg(not(any(target_os = "android", target_os = "ios")))]
#[tauri::command(async)]
pub(crate) fn export_library_backup_to_path(
    window: tauri::WebviewWindow,
    library: State<'_, Mutex<Library>>,
    path: PathBuf,
) -> Result<(), String> {
    check_backup_dialog_path(&window, &path)?;
    Ok(with_library(&library, |lib| lib.export_backup_to_path(&path))?)
}

#[cfg(not(any(target_os = "android", target_os = "ios")))]
#[tauri::command(async)]
pub(crate) fn restore_library_backup_from_path(
    window: tauri::WebviewWindow,
    library: State<'_, Mutex<Library>>,
    state: State<'_, BackingState>,
    path: PathBuf,
    activation_seq: Option<u64>,
) -> Result<LibraryRestoreBackupResult, IpcCommandError> {
    check_backup_dialog_path(&window, &path).map_err(CommandError::restore_rejected)?;
    restore_backup_path_with_cleanup(
        &library,
        |seq| state.clear_for_library_restore(seq),
        &path,
        activation_seq,
    )
}
