use serde::{Deserialize, Serialize};
use std::{fs, io::{Read, Write}, path::{Path, PathBuf}, sync::Mutex, time::{SystemTime, UNIX_EPOCH}};
use stringnote_library::Library;
use tauri::State;

#[derive(Clone, Debug, Default, Deserialize, Serialize)]
#[serde(default, rename_all = "camelCase")]
struct Route {
    active: Option<PathBuf>,
    previous: Option<PathBuf>,
    pending_parent: Option<PathBuf>,
}

pub struct LibraryLocation {
    default: PathBuf,
    actual: PathBuf,
    route: Mutex<Route>,
    warning: Option<String>,
    locked_by_env: bool,
    _instance_guard: Option<fs::File>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LocationInfo {
    current: String,
    default_path: String,
    native_directory_controls: bool,
    reveal_in_finder: bool,
    pending_parent: Option<String>,
    locked_by_env: bool,
    warning: Option<String>,
}

fn pretty(path: &Path) -> String {
    let path = path.to_string_lossy();
    if let Some(unc) = path.strip_prefix(r"\\?\UNC\") { return format!(r"\\{unc}"); }
    path.strip_prefix(r"\\?\").unwrap_or(&path).to_owned()
}

fn persist(directory: &Path, route: &Route) -> Result<(), String> {
    let stamp = SystemTime::now().duration_since(UNIX_EPOCH).map_err(|error| error.to_string())?.as_nanos();
    let pending = directory.join(format!(".library-location-{stamp}.tmp"));
    let payload = serde_json::to_vec(route).map_err(|error| error.to_string())?;
    let mut file = fs::OpenOptions::new().write(true).create_new(true).open(&pending).map_err(|error| error.to_string())?;
    let result = (|| {
        file.write_all(&payload)?;
        file.sync_all()?;
        drop(file);
        fs::rename(&pending, directory.join("library-location.json"))
    })();
    if let Err(error) = result { let _ = fs::remove_file(pending); return Err(error.to_string()); }
    Ok(())
}

fn read_route(directory: &Path) -> Result<Route, String> {
    let file = match fs::File::open(directory.join("library-location.json")) {
        Ok(file) => file,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(Route::default()),
        Err(error) => return Err(error.to_string()),
    };
    let mut data = Vec::new();
    file.take(32_769).read_to_end(&mut data).map_err(|error| error.to_string())?;
    if data.len() > 32_768 { return Err("曲库目录配置无效。".into()); }
    let route: Route = serde_json::from_slice(&data).map_err(|_| "曲库目录配置已损坏，未创建空曲库。")?;
    if [&route.active, &route.previous, &route.pending_parent].into_iter().flatten().any(|path| !path.is_absolute()) {
        return Err("曲库目录配置包含无效路径。".into());
    }
    Ok(route)
}

impl LibraryLocation {
    #[cfg(any(target_os = "android", test))]
    pub(crate) fn start_android(directory: PathBuf) -> Result<(Library, Self), String> {
        // Android has one app-private library and one main Activity. The desktop
        // migration lock is not part of opening the SQLite library on Android.
        let library = Library::open(&directory).map_err(|error| error.to_string())?;
        Ok((library, Self {
            default: directory.clone(), actual: directory, route: Mutex::new(Route::default()),
            warning: None, locked_by_env: false, _instance_guard: None,
        }))
    }

    #[cfg(not(target_os = "android"))]
    pub fn start(default: PathBuf, override_directory: Option<PathBuf>) -> Result<(Library, Self), String> {
        if let Some(directory) = override_directory {
            let library = Library::open(&directory).map_err(|error| error.to_string())?;
            return Ok((library, Self {
                default, actual: directory, route: Mutex::new(Route::default()),
                warning: None, locked_by_env: true, _instance_guard: None,
            }));
        }
        fs::create_dir_all(&default).map_err(|error| error.to_string())?;
        let guard = fs::OpenOptions::new().create(true).truncate(false).read(true).write(true)
            .open(default.join("library-location.lock")).map_err(|error| error.to_string())?;
        guard.try_lock().map_err(|error| match error {
            fs::TryLockError::WouldBlock => "已有弦笺窗口在使用此配置，请先退出再打开。".to_owned(),
            fs::TryLockError::Error(error) => format!("无法取得曲库目录锁：{error}"),
        })?;
        let mut route = read_route(&default)?;
        let mut warning = None;
        let mut actual = route.active.clone().unwrap_or_else(|| default.clone());
        if route.active.is_some() && !actual.join("stringnote.db").is_file() {
            actual = route.previous.as_ref().filter(|path| path.join("stringnote.db").is_file()).cloned()
                .or_else(|| default.join("stringnote.db").is_file().then(|| default.clone()))
                .ok_or("当前曲库目录不可用，也没有可回退的旧库。未创建空曲库。")?;
            warning = Some("新目录不可用，暂用原曲库副本；原目录配置未被修改。".into());
        }
        let mut library = Library::open(&actual).map_err(|error| error.to_string())?;

        if warning.is_none() && let Some(parent) = route.pending_parent.clone() {
            let outcome = (|| {
                let target = library.copy_to_new_directory(&parent).map_err(|error| error.to_string())?;
                let replacement = Library::open(&target).map_err(|error| error.to_string())?;
                let next = Route { active: Some(target.clone()), previous: Some(actual.clone()), pending_parent: None };
                persist(&default, &next)?;
                Ok::<_, String>((target, replacement, next))
            })();
            match outcome {
                Ok((target, replacement, next)) => { actual = target; library = replacement; route = next; }
                Err(error) => {
                    let mut next = route.clone();
                    next.pending_parent = None;
                    if persist(&default, &next).is_ok() { route = next; }
                    warning = Some(format!("目录迁移未切换，继续使用原曲库：{error}"));
                }
            }
        }

        Ok((library, Self { default, actual, route: Mutex::new(route), warning, locked_by_env: false, _instance_guard: Some(guard) }))
    }

    pub fn current_path(&self) -> &Path { &self.actual }

    fn info(&self, route: &Route) -> LocationInfo {
        LocationInfo {
            current: pretty(&self.actual), default_path: pretty(&self.default),
            native_directory_controls: cfg!(target_os = "windows"),
            reveal_in_finder: cfg!(target_os = "macos"),
            pending_parent: route.pending_parent.as_deref().map(pretty),
            locked_by_env: self.locked_by_env, warning: self.warning.clone(),
        }
    }

    fn schedule(&self, parent: Option<PathBuf>, to_default: bool) -> Result<LocationInfo, String> {
        if self.locked_by_env { return Err("当前目录由隔离环境指定，不能在这里变更。".into()); }
        if !cfg!(target_os = "windows") { return Err("此平台使用应用专用曲库目录。".into()); }
        let parent = if to_default { Some(self.default.clone()) } else { parent };
        let parent = parent.map(|path| {
            if !path.is_absolute() { return Err("请选择有效的目标目录。".to_owned()); }
            let candidate = path.canonicalize().map_err(|error| error.to_string())?;
            let active = self.actual.canonicalize().map_err(|error| error.to_string())?;
            if to_default && active.starts_with(&candidate) {
                return Err("当前曲库已在默认目录内，无需迁回。".into());
            }
            if !candidate.is_dir() || candidate.starts_with(&active) {
                return Err("请选择当前曲库之外的上级目录。".into());
            }
            Ok(candidate)
        }).transpose()?;
        let mut route = self.route.lock().map_err(|error| error.to_string())?;
        let mut next = route.clone();
        if self.warning.is_some() && parent.is_some() {
            next.active = Some(self.actual.clone());
        }
        next.pending_parent = parent;
        persist(&self.default, &next)?;
        *route = next;
        Ok(self.info(&route))
    }
}

#[tauri::command]
pub fn library_location(state: State<'_, LibraryLocation>) -> Result<LocationInfo, String> {
    let route = state.route.lock().map_err(|error| error.to_string())?;
    Ok(state.info(&route))
}

#[tauri::command(async)]
pub fn schedule_library_directory(state: State<'_, LibraryLocation>, parent: Option<String>, to_default: bool) -> Result<LocationInfo, String> {
    state.schedule(parent.map(PathBuf::from), to_default)
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StorageStats {
    db_bytes: u64,
    asset_files: u64,
    asset_bytes: u64,
    song_count: usize,
}

#[tauri::command(async)]
pub fn open_library_directory(state: State<'_, LibraryLocation>) -> Result<(), String> {
    crate::platform::open_directory(&pretty(state.current_path()))
}

#[tauri::command(async)]
pub fn library_storage_stats(
    location: State<'_, LibraryLocation>,
    library: State<'_, Mutex<Library>>,
) -> Result<StorageStats, String> {
    let root = location.current_path();
    let db_bytes = ["stringnote.db", "stringnote.db-wal", "stringnote.db-shm"]
        .iter()
        .filter_map(|name| fs::metadata(root.join(name)).ok())
        .map(|meta| meta.len())
        .sum();
    let mut asset_files = 0u64;
    let mut asset_bytes = 0u64;
    if let Ok(entries) = fs::read_dir(root.join("assets")) {
        for entry in entries.flatten() {
            if let Ok(meta) = entry.metadata() && meta.is_file() {
                asset_files += 1;
                asset_bytes += meta.len();
            }
        }
    }
    let song_count = library
        .lock()
        .map_err(|error| error.to_string())?
        .song_count()
        .map_err(|error| error.to_string())?;
    Ok(StorageStats {
        db_bytes,
        asset_files,
        asset_bytes,
        song_count,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn android_start_reopens_existing_library_without_touching_desktop_lock() {
        let stamp = SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_nanos();
        let directory = std::env::temp_dir().join(format!("stringnote-android-location-{}-{stamp}", std::process::id()));
        fs::create_dir(&directory).unwrap();
        struct Cleanup(PathBuf);
        impl Drop for Cleanup { fn drop(&mut self) { let _ = fs::remove_dir_all(&self.0); } }
        let cleanup = Cleanup(directory);
        let path = cleanup.0.as_path();
        let mut existing = Library::open(path).unwrap();
        existing.create_category("Android 原曲库").unwrap();
        assert_eq!(existing.song_count().unwrap(), 0);
        drop(existing);
        let db_path = path.join("stringnote.db");
        assert!(db_path.is_file());

        // Treating this as a lock file would fail even on a desktop filesystem.
        let lock_path = path.join("library-location.lock");
        fs::create_dir(&lock_path).unwrap();
        fs::write(lock_path.join("sentinel"), b"keep").unwrap();
        let metadata_path = path.join("library-location.json");
        fs::write(&metadata_path, b"not an Android configuration").unwrap();
        let (library, location) = LibraryLocation::start_android(path.to_path_buf()).unwrap();

        assert_eq!(library.song_count().unwrap(), 0);
        assert!(library.categories().unwrap().iter().any(|label| label == "Android 原曲库"));
        assert_eq!(location.current_path(), path);
        assert!(location._instance_guard.is_none());
        assert_eq!(fs::read(lock_path.join("sentinel")).unwrap(), b"keep");
        assert_eq!(fs::read(metadata_path).unwrap(), b"not an Android configuration");
        assert!(db_path.is_file());
    }
}
