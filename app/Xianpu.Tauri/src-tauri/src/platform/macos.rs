use super::file_open::{OpenInbox, acceptable, local_finder_url};
use std::{path::Path, process::Command};
use tauri::{AppHandle, Emitter, Manager, RunEvent, Window, WindowEvent};

pub(super) fn open_directory(path: &str) -> Result<(), String> {
    let directory = Path::new(path);
    if !directory.is_absolute() || !directory.is_dir() {
        return Err("找不到要在访达中打开的曲库目录。".into());
    }
    open(directory)
}

pub(super) fn open_external_url(url: &str) -> Result<(), String> {
    let repo = "https://github.com/li-songbai/StringNote";
    if url != repo && !url.strip_prefix(repo).is_some_and(|tail| tail.starts_with('/')) {
        return Err("只允许打开弦笺的 GitHub 页面。".into());
    }
    open(url)
}

fn open(value: impl AsRef<std::ffi::OsStr>) -> Result<(), String> {
    let output = Command::new("/usr/bin/open")
        .arg(value)
        .output()
        .map_err(|error| format!("无法打开：{error}"))?;
    if output.status.success() {
        Ok(())
    } else {
        Err(format!("系统未能打开：{}", String::from_utf8_lossy(&output.stderr).trim()))
    }
}

fn focus_main(app: &AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.show();
        let _ = window.unminimize();
        let _ = window.set_focus();
    }
}

pub(super) fn on_run_event(app: &AppHandle, event: RunEvent) {
    match event {
        RunEvent::Opened { urls, .. } => {
            let paths: Vec<_> = urls.iter()
                .filter(|url| local_finder_url(url))
                .filter_map(|url| url.to_file_path().ok())
                .filter(|path| acceptable(path))
                .take(32)
                .collect();
            if !paths.is_empty() {
                app.state::<OpenInbox>().add(paths);
                focus_main(app);
                let _ = app.emit("stringnote-platform-open", ());
            }
        }
        RunEvent::Reopen { .. } => focus_main(app),
        _ => {}
    }
}

pub(super) fn set_practice_fullscreen(window: &Window, enabled: bool) -> Result<(), String> {
    if window.label() != "main" {
        return Err("只能切换弦笺主窗口的全屏状态。".into());
    }
    window.set_fullscreen(enabled).map_err(|error| error.to_string())
}

pub(super) fn on_window_event(window: &Window, event: &WindowEvent) {
    if window.label() == "main" && matches!(event, WindowEvent::Resized(_) | WindowEvent::Focused(true))
        && window.is_fullscreen().is_ok_and(|enabled| !enabled)
    {
        let _ = window.emit("stringnote-macos-fullscreen-exited", ());
    }
}
