use super::{check_dialog_path, upload};
use std::{
    path::PathBuf,
    sync::{Arc, Mutex},
};
use stringnote_library::{
    LegacyImport, LegacyLibraryDetection, LegacyMigrationReport, Library,
    detect_legacy_wpf_library_in,
};
use stringnote_score::Score;
use tauri::{Manager, State, ipc::Request};

#[tauri::command(async)]
pub(crate) fn read_legacy_drill_log(
    app: tauri::AppHandle,
    request: Request<'_>,
) -> Result<stringnote_library::LegacyDrillLog, String> {
    let bytes = upload(&request, 128 * 1024 * 1024)?;
    let scratch = app.path().app_cache_dir().ok();
    stringnote_library::read_legacy_drill_log_in(&bytes, scratch.as_deref())
        .map_err(|error| error.to_string())
}

#[tauri::command(async)]
pub(crate) fn read_legacy_theory_notes(
    app: tauri::AppHandle,
    request: Request<'_>,
) -> Result<Vec<serde_json::Value>, String> {
    let bytes = upload(&request, 128 * 1024 * 1024)?;
    let scratch = app.path().app_cache_dir().ok();
    stringnote_library::read_legacy_theory_notes_in(&bytes, scratch.as_deref())
        .map_err(|error| error.to_string())
}

#[tauri::command(async)]
pub(crate) fn import_legacy_backing(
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
    file.take(MAX_DB_BYTES + 1)
        .read_to_end(&mut snapshot)
        .map_err(|error| error.to_string())?;
    if snapshot.len() as u64 > MAX_DB_BYTES {
        return Err("旧版数据库备份不能超过 128 MiB。".into());
    }
    // Probe audio durations outside Mutex<Library> and SQLite write transactions.
    let durations =
        stringnote_library::probe_legacy_backing_durations(&snapshot, source_dir, &|bytes| {
            stringnote_audio::Track::decode(Arc::from(bytes))
                .ok()
                .map(|track| track.duration())
        });
    library
        .lock()
        .map_err(|error| error.to_string())?
        .import_legacy_backing_scoped(&snapshot, source_dir, song_id.as_deref(), |bytes| {
            stringnote_library::lookup_probed_duration(&durations, bytes)
        })
        .map_err(|error| error.to_string())
}

#[tauri::command(async)]
pub(crate) fn import_legacy_library(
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

fn default_legacy_wpf_dir() -> Option<PathBuf> {
    std::env::var_os("LOCALAPPDATA").map(|base| PathBuf::from(base).join("Xianpu"))
}

#[tauri::command(async)]
pub(crate) fn detect_legacy_wpf_library() -> Option<LegacyLibraryDetection> {
    let default_dir = default_legacy_wpf_dir()?;
    detect_legacy_wpf_library_in(&default_dir)
}

#[tauri::command(async)]
pub(crate) fn migrate_legacy_wpf_directory(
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
pub(crate) fn decode_share_v1(request: Request<'_>) -> Result<Score, String> {
    let bytes = upload(&request, 256 * 1024)?;
    stringnote_score::decode_legacy_share_v1(&bytes).map_err(|error| error.to_string())
}

#[tauri::command(async)]
pub(crate) fn decode_share_v2(request: Request<'_>) -> Result<Score, String> {
    let bytes = upload(&request, 256 * 1024)?;
    stringnote_score::decode_legacy_share_v2(&bytes).map_err(|error| error.to_string())
}
