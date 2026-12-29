pub(crate) mod tray;
pub(crate) mod file_open;

#[cfg(target_os = "android")]
mod android;
#[cfg(target_os = "android")]
pub(crate) use android::plugins as android_plugins;

#[derive(serde::Serialize, serde::Deserialize, Default)]
pub(crate) struct AndroidIncoming {
    pub token: Option<String>,
    pub name: Option<String>,
}

#[tauri::command(async)]
pub(crate) fn android_attach_bridge(app: tauri::AppHandle) -> Result<(), String> {
    #[cfg(target_os = "android")]
    { android::attach_bridge(&app) }
    #[cfg(not(target_os = "android"))]
    { let _ = app; Ok(()) }
}

#[tauri::command(async)]
pub(crate) fn android_incoming(app: tauri::AppHandle) -> Result<AndroidIncoming, String> {
    #[cfg(target_os = "android")]
    { android::peek(&app) }
    #[cfg(not(target_os = "android"))]
    { let _ = app; Ok(AndroidIncoming::default()) }
}

#[tauri::command(async)]
pub(crate) fn android_import_incoming(app: tauri::AppHandle, token: String, accept: bool,
    activation_seq: Option<u64>,
    backing: tauri::State<'_, crate::BackingState>, library: tauri::State<'_, crate::Mutex<crate::Library>>,
) -> Result<Option<crate::ImportedScore>, String> {
    #[cfg(target_os = "android")]
    { android::consume(&app, &token, accept, activation_seq, &backing, &library) }
    #[cfg(not(target_os = "android"))]
    { let _ = (app, token, accept, activation_seq, backing, library); Err("此功能仅适用于 Android。".into()) }
}

#[tauri::command(async)]
pub(crate) fn android_share_pack(app: tauri::AppHandle, id: String, revision: i64,
    library: tauri::State<'_, crate::Mutex<crate::Library>>,
) -> Result<(), String> {
    #[cfg(target_os = "android")]
    { android::share(&app, &library, &id, revision) }
    #[cfg(not(target_os = "android"))]
    { let _ = (app, id, revision, library); Err("此功能仅适用于 Android。".into()) }
}

#[derive(Default, serde::Serialize, serde::Deserialize)]
pub(crate) struct AndroidClipboard {
    focused: bool,
    text: Option<String>,
}

#[tauri::command(async)]
pub(crate) fn android_read_clipboard(app: tauri::AppHandle) -> Result<AndroidClipboard, String> {
    #[cfg(target_os = "android")]
    { android::clipboard(&app) }
    #[cfg(not(target_os = "android"))]
    { let _ = app; Ok(AndroidClipboard::default()) }
}

#[tauri::command(async)]
pub(crate) fn android_microphone(app: tauri::AppHandle) -> Result<bool, String> {
    #[cfg(target_os = "android")]
    { android::granted(&app, "microphone") }
    #[cfg(not(target_os = "android"))]
    { let _ = app; Ok(true) }
}

/// Called only from the explicit local-network send/receive actions.
#[tauri::command(async)]
pub(crate) fn android_local_network(app: tauri::AppHandle) -> Result<bool, String> {
    #[cfg(target_os = "android")]
    { android::granted(&app, "localNetwork") }
    #[cfg(not(target_os = "android"))]
    { let _ = app; Ok(true) }
}

/// Read-only permission gate for an opted-in foreground observation; never prompts.
#[tauri::command(async)]
pub(crate) fn android_local_network_status(app: tauri::AppHandle) -> Result<bool, String> {
    #[cfg(target_os = "android")]
    { android::granted(&app, "localNetworkStatus") }
    #[cfg(not(target_os = "android"))]
    { let _ = app; Ok(true) }
}

#[tauri::command(async)]
pub(crate) fn android_scan_lan_code(app: tauri::AppHandle) -> Result<Option<String>, String> {
    #[cfg(target_os = "android")]
    { android::scan_code(&app, "scanLanCode") }
    #[cfg(not(target_os = "android"))]
    { let _ = app; Ok(None) }
}

#[tauri::command(async)]
pub(crate) fn android_scan_share_code(app: tauri::AppHandle) -> Result<Option<String>, String> {
    #[cfg(target_os = "android")]
    { android::scan_code(&app, "scanShareCode") }
    #[cfg(not(target_os = "android"))]
    { let _ = app; Ok(None) }
}

#[tauri::command(async)]
pub(crate) fn android_lan_multicast(app: tauri::AppHandle, active: bool) -> Result<bool, String> {
    #[cfg(target_os = "android")]
    { android::set_multicast(&app, active) }
    #[cfg(not(target_os = "android"))]
    { let _ = (app, active); Ok(true) }
}

#[tauri::command(async)]
pub(crate) fn android_update_manifest(app: tauri::AppHandle) -> Result<serde_json::Value, String> {
    #[cfg(target_os = "android")]
    { android::update_manifest(&app) }
    #[cfg(not(target_os = "android"))]
    { let _ = app; Err("此平台不支持 Android 更新。".into()) }
}

#[tauri::command(async)]
pub(crate) fn open_android_update(app: tauri::AppHandle, version: String, android_only: bool) -> Result<(), String> {
    #[cfg(target_os = "android")]
    { android::open_update(&app, version, android_only) }
    #[cfg(not(target_os = "android"))]
    { let _ = (app, version, android_only); Err("此平台不支持 Android 更新。".into()) }
}

#[tauri::command(async)]
pub(crate) fn android_audio_focus(app: tauri::AppHandle, acquire: bool, background_title: Option<String>, background_only: Option<bool>) -> Result<bool, String> {
    #[cfg(target_os = "android")]
    { if acquire { android::acquire_audio(&app, background_title) } else { android::release_audio(&app, background_only.unwrap_or(false)).map(|_| true) } }
    #[cfg(not(target_os = "android"))]
    { let _ = (app, acquire, background_title, background_only); Ok(true) }
}

#[tauri::command(async)]
pub(crate) fn android_set_system_bars(app: tauri::AppHandle, dark: bool) -> Result<(), String> {
    #[cfg(target_os = "android")]
    { android::set_system_bars(&app, dark) }
    #[cfg(not(target_os = "android"))]
    { let _ = (app, dark); Ok(()) }
}

#[cfg(target_os = "windows")]
pub(crate) use windows::desktop_plugins;

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct PlatformCapabilities {
    windows_shell: bool,
    macos_shell: bool,
    macos_update_arch: Option<&'static str>,
    desktop_updates: bool,
    legacy_wpf: bool,
    android_practice: bool,
}

#[tauri::command]
pub(crate) fn platform_capabilities() -> PlatformCapabilities {
    PlatformCapabilities {
        windows_shell: cfg!(target_os = "windows"),
        macos_shell: cfg!(target_os = "macos"),
        macos_update_arch: match (std::env::consts::OS, std::env::consts::ARCH) {
            ("macos", "aarch64") => Some("arm64"),
            ("macos", "x86_64") => Some("x86_64"),
            _ => None,
        },
        desktop_updates: cfg!(target_os = "windows"),
        legacy_wpf: cfg!(target_os = "windows"),
        android_practice: cfg!(target_os = "android"),
    }
}

#[derive(Clone, Default, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct AndroidAudioPause {
    pub(crate) position: Option<f64>,
    pub(crate) keep_backing: bool,
    pub(crate) reason: &'static str,
    pub(crate) resumable: bool,
}

#[tauri::command(async)]
pub(crate) fn android_pause_for_background(app: tauri::AppHandle) -> Result<AndroidAudioPause, String> {
    #[cfg(target_os = "android")]
    { android::visibility_pause(&app) }
    #[cfg(not(target_os = "android"))]
    { let _ = app; Ok(AndroidAudioPause::default()) }
}

pub(crate) fn configure_file_open(app: &tauri::AppHandle, directory: &std::path::Path) -> Result<bool, String> {
    #[cfg(target_os = "windows")]
    { windows::file_open::configure(app, &directory.join("windows-open")) }
    #[cfg(not(target_os = "windows"))]
    { let _ = (app, directory); Ok(true) }
}

#[cfg(target_os = "windows")]
mod windows;
#[cfg(target_os = "macos")]
mod macos;

#[derive(Clone, serde::Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub(crate) struct TrayMenuPayload {
    pub metronome_playing: bool,
    pub metronome_bpm: i32,
    pub muted: bool,
}

#[tauri::command]
pub(crate) fn tray_menu_state(app: tauri::AppHandle) -> Result<TrayMenuPayload, String> {
    #[cfg(target_os = "windows")]
    {
        let state = windows::tray::menu_state(&app)?;
        Ok(TrayMenuPayload {
            metronome_playing: state.metronome_playing,
            metronome_bpm: state.metronome_bpm,
            muted: state.muted,
        })
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = app;
        Ok(TrayMenuPayload { metronome_playing: false, metronome_bpm: 90, muted: false })
    }
}

#[tauri::command(async)]
pub(crate) fn tray_menu_action(
    app: tauri::AppHandle,
    action: String,
    value: Option<String>,
) -> Result<TrayMenuPayload, String> {
    #[cfg(target_os = "windows")]
    {
        let state = windows::tray::menu_action(&app, &action, value.as_deref())?;
        Ok(TrayMenuPayload {
            metronome_playing: state.metronome_playing,
            metronome_bpm: state.metronome_bpm,
            muted: state.muted,
        })
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = (app, action, value);
        Err("此托盘操作仅适用于 Windows。".into())
    }
}

#[tauri::command]
pub(crate) fn pending_windows_exit(app: tauri::AppHandle) -> Result<Option<u32>, String> {
    #[cfg(target_os = "windows")]
    { windows::tray::pending_exit(&app) }
    #[cfg(not(target_os = "windows"))]
    { let _ = app; Ok(None) }
}

#[tauri::command]
pub(crate) fn finish_windows_exit(app: tauri::AppHandle, token: u32, saved: bool) -> Result<(), String> {
    #[cfg(target_os = "windows")]
    { windows::tray::finish_exit(&app, token, saved) }
    #[cfg(not(target_os = "windows"))]
    { let _ = (app, token, saved); Err("此关闭协议仅适用于 Windows。".into()) }
}

pub(crate) fn setup(app: &tauri::AppHandle) -> tauri::Result<()> {
    #[cfg(target_os = "windows")]
    { windows::tray::setup(app) }
    #[cfg(not(target_os = "windows"))]
    { let _ = app; Ok(()) }
}

pub(crate) fn on_window_event(window: &tauri::Window, event: &tauri::WindowEvent) {
    #[cfg(target_os = "windows")]
    windows::tray::on_window_event(window, event);
    #[cfg(target_os = "macos")]
    macos::on_window_event(window, event);
    #[cfg(not(any(target_os = "windows", target_os = "macos")))]
    let _ = (window, event);
}

pub(super) fn update_tray_close_label(app: &tauri::AppHandle, enabled: bool) {
    #[cfg(target_os = "windows")]
    windows::tray::update_close_label(app, enabled);
    #[cfg(not(target_os = "windows"))]
    let _ = (app, enabled);
}

pub(crate) fn sync_tray_tooltip(app: &tauri::AppHandle) {
    #[cfg(target_os = "windows")]
    windows::tray::sync_tooltip(app);
    #[cfg(not(target_os = "windows"))]
    let _ = app;
}

pub(super) fn validate_github_url(raw: &str) -> Result<String, String> {
    if raw.chars().any(|ch| ch.is_control() || ch.is_whitespace() || matches!(ch, '"' | ',' | '\\')) {
        return Err("只允许在浏览器中打开弦笺的 GitHub 页面。".into());
    }
    let parsed = tauri::Url::parse(raw).map_err(|_| "链接格式无效。".to_string())?;
    let valid_path = parsed.path() == "/li-songbai/StringNote"
        || parsed.path().starts_with("/li-songbai/StringNote/");
    if parsed.scheme() != "https"
        || parsed.host_str() != Some("github.com")
        || parsed.port().is_some()
        || !parsed.username().is_empty()
        || parsed.password().is_some()
        || !valid_path
    {
        return Err("只允许在浏览器中打开弦笺的 GitHub 页面。".into());
    }
    Ok(parsed.to_string())
}

#[tauri::command(async)]
pub(crate) fn set_practice_fullscreen(window: tauri::Window, enabled: bool) -> Result<(), String> {
    #[cfg(target_os = "windows")]
    { windows::set_practice_fullscreen(&window, enabled) }
    #[cfg(target_os = "macos")]
    { macos::set_practice_fullscreen(&window, enabled) }
    #[cfg(not(any(target_os = "windows", target_os = "macos")))]
    { let _ = (window, enabled); Err("此平台暂不支持练曲全屏。".into()) }
}

pub(crate) fn default_legacy_wpf_dir() -> Option<std::path::PathBuf> {
    #[cfg(target_os = "windows")]
    { windows::default_legacy_wpf_dir() }
    #[cfg(not(target_os = "windows"))]
    { None }
}

pub(crate) fn open_directory(path: &str) -> Result<(), String> {
    #[cfg(target_os = "windows")]
    { windows::open_directory(path) }
    #[cfg(target_os = "macos")]
    { macos::open_directory(path) }
    #[cfg(not(any(target_os = "windows", target_os = "macos")))]
    { let _ = path; Err("此平台暂不支持打开曲库目录。".into()) }
}

#[tauri::command(async)]
pub(crate) fn open_external_url(url: String) -> Result<(), String> {
    let url = validate_github_url(&url)?;
    #[cfg(target_os = "windows")]
    { windows::open_external_url(&url) }
    #[cfg(target_os = "macos")]
    { macos::open_external_url(&url) }
    #[cfg(not(any(target_os = "windows", target_os = "macos")))]
    { let _ = url; Err("此平台暂不支持直接打开外部链接。".into()) }
}

pub(crate) fn on_run_event(app: &tauri::AppHandle, event: tauri::RunEvent) {
    #[cfg(target_os = "macos")]
    macos::on_run_event(app, event);
    #[cfg(not(target_os = "macos"))]
    let _ = (app, event);
}

#[cfg(test)]
mod url_tests {
    use super::validate_github_url;

    #[test]
    fn validates_stringnote_github_urls_and_blocks_traversal_or_other_repos() {
        assert!(validate_github_url("https://github.com/li-songbai/StringNote").is_ok());
        assert!(validate_github_url("https://github.com/li-songbai/StringNote/releases/latest").is_ok());
        assert!(validate_github_url("https://github.com/other/repo").is_err());
        assert!(validate_github_url("https://github.com/li-songbai/StringNote/../../other/repo").is_err());
        assert!(validate_github_url("https://github.com/li-songbai/StringNote,evil").is_err());
        assert!(validate_github_url("http://github.com/li-songbai/StringNote").is_err());
    }
}
