pub(super) mod tray;
pub(super) mod file_open;

pub(crate) fn desktop_plugins(builder: tauri::Builder<tauri::Wry>) -> tauri::Builder<tauri::Wry> {
    builder.manage(tray::DesktopExit::default())
        .plugin(tauri_plugin_process::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
}

pub(super) fn set_practice_fullscreen(window: &tauri::Window, enabled: bool) -> Result<(), String> {
    if window.label() != "main" { return Err("只能切换弦笺主窗口的全屏状态。".into()); }
    window.set_fullscreen(enabled).map_err(|error| error.to_string())
}

pub(super) fn open_directory(path: &str) -> Result<(), String> {
    let windows = std::env::var_os("SystemRoot").map(std::path::PathBuf::from)
        .ok_or("找不到 Windows 系统目录。")?;
    std::process::Command::new(windows.join("explorer.exe")).arg(path)
        .spawn().map_err(|error| error.to_string())?;
    Ok(())
}

pub(super) fn open_external_url(url: &str) -> Result<(), String> {
    if !url.starts_with("https://github.com/") {
        return Err("只允许在浏览器中打开 GitHub 发布页面。".into());
    }
    let windows = std::env::var_os("SystemRoot").map(std::path::PathBuf::from)
        .ok_or("找不到 Windows 系统目录。")?;
    std::process::Command::new(windows.join("explorer.exe")).arg(url)
        .spawn().map_err(|error| error.to_string())?;
    Ok(())
}
