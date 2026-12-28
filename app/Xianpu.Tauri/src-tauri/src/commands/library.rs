use super::{ImportedScore, STALE_ACTIVATION_ERROR, activate_with_seq, activation_seq_header, upload};
#[cfg(not(any(target_os = "android", target_os = "ios")))]
use super::check_dialog_path;
use crate::backing::BackingState;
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
    library
        .lock()
        .map_err(|error| error.to_string())?
        .recent_scores_for_listening(limit.unwrap_or(16))
        .map_err(|error| error.to_string())
}

#[tauri::command(async)]
pub(crate) fn list_library_categories(
    library: State<'_, Mutex<Library>>,
) -> Result<Vec<stringnote_library::CategoryCount>, String> {
    library
        .lock()
        .map_err(|error| error.to_string())?
        .category_counts()
        .map_err(|error| error.to_string())
}

#[tauri::command(async)]
pub(crate) fn create_library_category(
    library: State<'_, Mutex<Library>>,
    label: &str,
) -> Result<(), String> {
    library
        .lock()
        .map_err(|error| error.to_string())?
        .create_category(label)
        .map_err(|error| error.to_string())
}

#[tauri::command(async)]
pub(crate) fn change_library_category(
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
pub(crate) fn search_library(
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
pub(crate) fn library_song_navigation(
    library: State<'_, Mutex<Library>>,
    current_id: Option<&str>,
    query: &str,
    favorites_only: Option<bool>,
    backing_only: Option<bool>,
    category: Option<&str>,
    sort: Option<stringnote_library::LibrarySort>,
) -> Result<stringnote_library::SongNavigation, String> {
    library
        .lock()
        .map_err(|error| error.to_string())?
        .song_navigation(
            current_id,
            query,
            favorites_only.unwrap_or(false),
            backing_only.unwrap_or(false),
            category,
            sort.unwrap_or_default(),
        )
        .map_err(|error| error.to_string())
}

#[tauri::command(async)]
pub(crate) fn peek_library_score_meta(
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
pub(crate) fn rehearsal_song_titles(
    library: State<'_, Mutex<Library>>,
    ids: Vec<String>,
) -> Result<Vec<(String, String)>, String> {
    library
        .lock()
        .map_err(|error| error.to_string())?
        .rehearsal_song_titles(&ids)
        .map_err(|error| error.to_string())
}

pub(crate) fn open_score_with_seq(
    library: &Mutex<Library>,
    state: &BackingState,
    id: &str,
    activation_seq: Option<u64>,
) -> Result<ImportedScore, String> {
    if state.is_activation_stale(activation_seq)? {
        return Err(STALE_ACTIVATION_ERROR.into());
    }
    let entry = library
        .lock()
        .map_err(|error| error.to_string())?
        .load_for_playback(id)
        .map_err(|error| error.to_string())?;
    activate_with_seq(entry, state, activation_seq)
}

#[tauri::command(async)]
pub(crate) fn open_library_score(
    library: State<'_, Mutex<Library>>,
    state: State<'_, BackingState>,
    id: &str,
    activation_seq: Option<u64>,
) -> Result<ImportedScore, String> {
    open_score_with_seq(&library, &state, id, activation_seq)
}

#[tauri::command(async)]
pub(crate) fn preview_media_cleanup(
    library: State<'_, Mutex<Library>>,
) -> Result<stringnote_library::MediaCleanupPreview, String> {
    library
        .lock()
        .map_err(|error| error.to_string())?
        .preview_media_cleanup()
        .map_err(|error| error.to_string())
}

#[tauri::command(async)]
pub(crate) fn cleanup_unused_media(
    library: State<'_, Mutex<Library>>,
    token: &str,
) -> Result<stringnote_library::MediaCleanupResult, String> {
    library
        .lock()
        .map_err(|error| error.to_string())?
        .cleanup_unused_media(token)
        .map_err(|error| error.to_string())
}

#[tauri::command(async)]
pub(crate) fn list_library_snapshots(
    library: State<'_, Mutex<Library>>,
) -> Result<Vec<stringnote_library::LibrarySnapshot>, String> {
    library
        .lock()
        .map_err(|error| error.to_string())?
        .list_snapshots()
        .map_err(|error| error.to_string())
}

#[tauri::command(async)]
pub(crate) fn create_library_snapshot(
    library: State<'_, Mutex<Library>>,
    manual: bool,
) -> Result<Option<stringnote_library::LibrarySnapshot>, String> {
    let library = library.lock().map_err(|error| error.to_string())?;
    let snapshot = if manual {
        library.create_manual_snapshot().map(Some)
    } else {
        library.maybe_create_auto_snapshot()
    };
    snapshot.map_err(|error| error.to_string())
}

#[tauri::command(async)]
pub(crate) fn restore_library_snapshot(
    library: State<'_, Mutex<Library>>,
    state: State<'_, BackingState>,
    id: &str,
    activation_seq: Option<u64>,
) -> Result<(), String> {
    library
        .lock()
        .map_err(|error| error.to_string())?
        .restore_snapshot(id)
        .map_err(|error| error.to_string())?;
    state.clear_for_library_restore(activation_seq)?;
    Ok(())
}

#[tauri::command(async)]
pub(crate) fn export_library_backup(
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
pub(crate) fn restore_library_backup(
    library: State<'_, Mutex<Library>>,
    state: State<'_, BackingState>,
    request: Request<'_>,
) -> Result<BackupSummary, String> {
    let activation_seq = activation_seq_header(&request)?;
    let bytes = upload(&request, 512 * 1024 * 1024)?;
    let summary = library
        .lock()
        .map_err(|error| error.to_string())?
        .restore_backup(&bytes)
        .map_err(|error| error.to_string())?;
    let _ = state.clear_for_library_restore(activation_seq);
    Ok(summary)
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
    library
        .lock()
        .map_err(|error| error.to_string())?
        .export_backup_to_path(&path)
        .map_err(|error| error.to_string())
}

#[cfg(not(any(target_os = "android", target_os = "ios")))]
#[tauri::command(async)]
pub(crate) fn restore_library_backup_from_path(
    window: tauri::WebviewWindow,
    library: State<'_, Mutex<Library>>,
    state: State<'_, BackingState>,
    path: PathBuf,
    activation_seq: Option<u64>,
) -> Result<BackupSummary, String> {
    check_backup_dialog_path(&window, &path)?;
    let summary = library
        .lock()
        .map_err(|error| error.to_string())?
        .restore_backup_from_path(&path)
        .map_err(|error| error.to_string())?;
    let _ = state.clear_for_library_restore(activation_seq);
    Ok(summary)
}
