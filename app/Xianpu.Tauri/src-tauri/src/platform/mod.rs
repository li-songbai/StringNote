pub(crate) mod tray;
pub(crate) mod file_open;

pub(crate) fn configure_file_open(app: &tauri::AppHandle, directory: &std::path::Path) -> Result<bool, String> {
    #[cfg(target_os = "windows")]
    { windows::file_open::configure(app, &directory.join("windows-open")) }
    #[cfg(not(target_os = "windows"))]
    { let _ = (app, directory); Ok(true) }
}

#[cfg(target_os = "windows")]
mod windows;

pub(crate) fn setup(app: &tauri::AppHandle) -> tauri::Result<()> {
    #[cfg(target_os = "windows")]
    { windows::tray::setup(app) }
    #[cfg(not(target_os = "windows"))]
    { let _ = app; Ok(()) }
}

pub(crate) fn on_window_event(window: &tauri::Window, event: &tauri::WindowEvent) {
    #[cfg(target_os = "windows")]
    windows::tray::on_window_event(window, event);
    #[cfg(not(target_os = "windows"))]
    let _ = (window, event);
}

pub(super) fn update_tray_close_label(app: &tauri::AppHandle, enabled: bool) {
    #[cfg(target_os = "windows")]
    windows::tray::update_close_label(app, enabled);
    #[cfg(not(target_os = "windows"))]
    let _ = (app, enabled);
}

#[tauri::command(async)]
pub(crate) fn set_practice_fullscreen(window: tauri::Window, enabled: bool) -> Result<(), String> {
    #[cfg(target_os = "windows")]
    { windows::set_practice_fullscreen(&window, enabled) }
    #[cfg(not(target_os = "windows"))]
    { let _ = (window, enabled); Err("此平台暂不支持练曲全屏。".into()) }
}

pub(crate) fn open_directory(path: &str) -> Result<(), String> {
    #[cfg(target_os = "windows")]
    { windows::open_directory(path) }
    #[cfg(not(target_os = "windows"))]
    { let _ = path; Err("此平台暂不支持打开曲库目录。".into()) }
}

#[tauri::command(async)]
pub(crate) fn open_external_url(url: String) -> Result<(), String> {
    #[cfg(target_os = "windows")]
    { windows::open_external_url(&url) }
    #[cfg(not(target_os = "windows"))]
    { let _ = url; Err("此平台暂不支持直接打开外部链接。".into()) }
}
