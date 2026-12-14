use serde::Serialize;
use std::{collections::VecDeque, path::PathBuf, sync::Mutex};
use tauri::State;

#[derive(Clone, Serialize)]
pub struct OpenTicket {
    id: u64,
    name: String,
}

struct Pending {
    id: u64,
    path: PathBuf,
    name: String,
}

#[derive(Default)]
pub struct OpenInbox(Mutex<(u64, VecDeque<Pending>)>);

#[cfg(target_os = "windows")]
pub(super) fn acceptable(path: &std::path::Path) -> bool {
    path.is_absolute() && path.file_name().and_then(|name| name.to_str()).is_some_and(|name| {
        let name = name.to_ascii_lowercase();
        [".xianpu", ".xianpupack", ".xianpu.json", ".xianpu.zip"].iter().any(|suffix| name.ends_with(suffix))
    })
}

impl OpenInbox {
    #[cfg(target_os = "windows")]
    pub(super) fn add(&self, paths: Vec<PathBuf>) {
        let Ok(mut queue) = self.0.lock() else { return; };
        for path in paths.into_iter().filter(|path| acceptable(path)) {
            if queue.1.len() >= 32 { break; }
            if queue.1.iter().any(|entry| entry.path == path) { continue; }
            let name = path.file_name().unwrap_or_default().to_string_lossy().into_owned();
            queue.0 += 1;
            let id = queue.0;
            queue.1.push_back(Pending { id, path, name });
        }
    }

    pub(crate) fn take(&self, id: u64) -> Result<PathBuf, String> {
        let mut queue = self.0.lock().map_err(|error| error.to_string())?;
        let index = queue.1.iter().position(|file| file.id == id).ok_or("这个打开请求已处理。")?;
        queue.1.remove(index).map(|file| file.path).ok_or_else(|| "找不到打开请求。".into())
    }
}

#[tauri::command]
pub fn pending_platform_open(state: State<'_, OpenInbox>) -> Result<Option<OpenTicket>, String> {
    let queue = state.0.lock().map_err(|error| error.to_string())?;
    Ok(queue.1.front().map(|file| OpenTicket { id: file.id, name: file.name.clone() }))
}

#[tauri::command]
pub fn dismiss_platform_open(state: State<'_, OpenInbox>, id: u64) -> Result<(), String> {
    state.take(id)?;
    Ok(())
}
