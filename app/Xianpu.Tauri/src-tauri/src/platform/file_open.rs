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

#[cfg(any(target_os = "windows", target_os = "macos", test))]
pub(super) fn acceptable(path: &std::path::Path) -> bool {
    path.is_absolute() && path.file_name().and_then(|name| name.to_str()).is_some_and(|name| {
        let name = name.to_ascii_lowercase();
        [".xianpu", ".xianpupack", ".xianpu.json", ".xianpu.zip"].iter().any(|suffix| name.ends_with(suffix))
    })
}

impl OpenInbox {
    #[cfg(any(target_os = "windows", target_os = "macos", test))]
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

#[cfg(any(target_os = "macos", test))]
pub(super) fn local_finder_url(url: &tauri::Url) -> bool {
    url.scheme() == "file" && matches!(url.host_str(), None | Some("localhost"))
        && url.query().is_none() && url.fragment().is_none()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn accepts_only_local_finder_file_urls() {
        for (url, valid) in [
            ("file:///tmp/Score.xianpu", true),
            ("file://localhost/tmp/Score.xianpupack", true),
            ("https://example.org/Score.xianpu", false),
            ("file://server/share/Score.xianpu", false),
            ("file:///tmp/Score.xianpu?foo=1", false),
            ("file:///tmp/Score.xianpu#test", false),
        ] {
            assert_eq!(local_finder_url(&tauri::Url::parse(url).unwrap()), valid);
        }
    }

    #[test]
    fn open_queue_preserves_order_deduplicates_and_is_bounded() {
        let root = std::env::temp_dir();
        let paths: Vec<_> = (0..40).map(|i| root.join(format!("{i}.xianpu"))).collect();
        let queue = OpenInbox::default();
        queue.add(vec![paths[0].clone(), paths[0].clone(), root.join("unrelated.zip")]);
        queue.add(paths.clone());
        assert!(queue.take(0).is_err());
        for (i, path) in paths.iter().enumerate().take(32) {
            assert_eq!(&queue.take(i as u64 + 1).unwrap(), path);
        }
        assert!(queue.take(33).is_err());
        assert!(queue.take(1).is_err());
    }
}
