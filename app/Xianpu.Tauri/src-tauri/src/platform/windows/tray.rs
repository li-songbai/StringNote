use super::super::tray::DesktopTray;
use std::sync::Mutex;
use tauri::{AppHandle, Emitter, Manager, WindowEvent};

const EXIT_REQUEST: &str = "stringnote-windows-exit-request";

#[derive(Default)]
struct ExitRequest {
    generation: u32,
    pending: Option<u32>,
}

impl ExitRequest {
    fn request(&mut self) -> u32 {
        if let Some(token) = self.pending {
            return token;
        }
        self.generation = self.generation.wrapping_add(1);
        self.pending = Some(self.generation);
        self.generation
    }

    fn finish(&mut self, token: u32) -> bool {
        if self.pending != Some(token) {
            return false;
        }
        self.pending = None;
        true
    }
}

#[derive(Default)]
pub(in crate::platform) struct DesktopExit(Mutex<ExitRequest>);

fn request_exit(app: &AppHandle) {
    reveal(app);
    let state = app.state::<DesktopExit>();
    let token = match state.0.lock() {
        Ok(mut request) => request.request(),
        Err(error) => {
            let _ = app.emit("stringnote-tray-error", format!("无法安全退出：{error}"));
            return;
        }
    };
    // If the WebView has not subscribed yet, it reads this pending token after subscribing.
    let _ = app.emit(EXIT_REQUEST, token);
}

pub(in crate::platform) fn pending_exit(app: &AppHandle) -> Result<Option<u32>, String> {
    app.state::<DesktopExit>().0.lock().map(|request| request.pending).map_err(|error| error.to_string())
}

pub(in crate::platform) fn finish_exit(app: &AppHandle, token: u32, saved: bool) -> Result<(), String> {
    let accepted = app.state::<DesktopExit>().0.lock().map_err(|error| error.to_string())?.finish(token);
    if accepted && saved {
        app.exit(0);
    }
    Ok(())
}

pub(super) fn reveal(app: &AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.show();
        let _ = window.unminimize();
        let _ = window.set_focus();
    }
}

pub fn setup(app: &AppHandle) -> tauri::Result<()> {
    use tauri::{
        menu::{Menu, MenuItem, PredefinedMenuItem, Submenu},
        tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    };
    let show = MenuItem::with_id(app, "tray-show", "恢复弦笺", true, None::<&str>)?;
    let tuner = MenuItem::with_id(app, "tray-tuner", "打开调音器", true, None::<&str>)?;
    let tick = MenuItem::with_id(app, "tray-tick", "节拍器开 / 关", true, None::<&str>)?;
    let bpm = Submenu::with_id(app, "tray-bpm", "节拍器速度", true)?;
    for value in [60, 70, 75, 80, 90, 100, 110, 120] {
        bpm.append(&MenuItem::with_id(app, format!("tray-bpm-{value}"), format!("{value} BPM"), true, None::<&str>)?)?;
    }
    let workspace = Submenu::with_items(app, "快速进入", true, &[])?;
    for (mode, title) in [("practice", "上琴练曲"), ("drill", "每日练功"), ("theory", "扒谱与指板"), ("compose", "写谱编曲")] {
        workspace.append(&MenuItem::with_id(app, format!("tray-workspace-{mode}"), title, true, None::<&str>)?)?;
    }
    let tone = Submenu::with_items(app, "默认吉他音色", true, &[])?;
    for (id, title) in [("steel", "木吉他"), ("nylon", "古典吉他"), ("electric", "电吉他清音"), ("overdrive", "电吉他失真")] {
        tone.append(&MenuItem::with_id(app, format!("tray-tone-{id}"), title, true, None::<&str>)?)?;
    }
    let follow = MenuItem::with_id(app, "tray-follow", "切换试听／伴奏自动跟拍", true, None::<&str>)?;
    let close = MenuItem::with_id(app, "tray-close", close_label(app.state::<DesktopTray>().hides_on_close()), true, None::<&str>)?;
    let mute = MenuItem::with_id(app, "tray-mute", "静音全部音频", true, None::<&str>)?;
    let settings = MenuItem::with_id(app, "tray-settings", "设置与曲库备份…", true, None::<&str>)?;
    let directory = MenuItem::with_id(app, "tray-directory", "打开曲库数据目录", true, None::<&str>)?;
    let check_update = MenuItem::with_id(app, "tray-update", "检查更新…", true, None::<&str>)?;
    let a = PredefinedMenuItem::separator(app)?;
    let b = PredefinedMenuItem::separator(app)?;
    let c = PredefinedMenuItem::separator(app)?;
    let d = PredefinedMenuItem::separator(app)?;
    let quit = MenuItem::with_id(app, "tray-quit", "退出弦笺", true, None::<&str>)?;
    let menu = Menu::with_items(app, &[&show, &a, &tuner, &tick, &bpm, &workspace, &tone, &b, &follow,
        &close, &mute, &c, &settings, &directory, &check_update, &d, &quit])?;
    app.manage(TrayMenuClose(close));
    let mut builder = TrayIconBuilder::with_id("stringnote-desktop")
        .menu(&menu).tooltip("弦笺 · StringNote").show_menu_on_left_click(false)
        .on_menu_event(move |app, event| match event.id().as_ref() {
            "tray-show" => reveal(app),
            "tray-tuner" => {
                reveal(app);
                let _ = app.emit("stringnote-tray-tuner", ());
            }
            "tray-tick" => {
                let app = app.clone();
                tauri::async_runtime::spawn(async move {
                    let result = app.state::<crate::backing::BackingState>().toggle_tray_metronome();
                    match result {
                        Ok(status) => {
                            let tip = if status.playing {
                                format!("弦笺 · 节拍器运行中 ({} BPM)", status.bpm)
                            } else {
                                "弦笺 · StringNote".into()
                            };
                            if let Some(tray) = app.tray_by_id("stringnote-desktop") {
                                let _ = tray.set_tooltip(Some(&tip));
                            }
                            let _ = app.emit("stringnote-metronome-changed", status);
                        }
                        Err(error) => { reveal(&app); let _ = app.emit("stringnote-tray-error", error); }
                    }
                });
            }
            "tray-settings" => {
                reveal(app);
                let _ = app.emit("stringnote-tray-settings", ());
            }
            "tray-update" => {
                reveal(app);
                let _ = app.emit("stringnote-tray-check-update", ());
            }
            "tray-follow" => { let _ = app.emit("stringnote-tray-follow", ()); }
            "tray-close" => {
                let state = app.state::<DesktopTray>();
                match state.set_hides_on_close(!state.hides_on_close()) {
                    Ok(status) => {
                        update_close_label(app, state.hides_on_close());
                        let _ = app.emit("stringnote-tray-status", status);
                    }
                    Err(error) => { reveal(app); let _ = app.emit("stringnote-tray-error", error); }
                }
            }
            "tray-mute" => {
                let muted = app.state::<crate::backing::BackingState>().toggle_tray_mute();
                let _ = mute.set_text(if muted { "静音全部音频 ✓" } else { "静音全部音频" });
                if let Some(tray) = app.tray_by_id("stringnote-desktop") {
                    let _ = tray.set_tooltip(Some(if muted { "弦笺 · 全局静音中" } else { "弦笺 · StringNote" }));
                }
                let _ = app.emit("stringnote-tray-mute", muted);
            }
            "tray-directory" => {
                if let Err(error) = crate::library_location::open_library_directory(app.state()) {
                    reveal(app);
                    let _ = app.emit("stringnote-tray-error", error);
                }
            }
            "tray-quit" => request_exit(app),
            id => {
                if let Some(mode) = id.strip_prefix("tray-workspace-") {
                    reveal(app);
                    let _ = app.emit("stringnote-tray-workspace", mode);
                } else if let Some(tone) = id.strip_prefix("tray-tone-") {
                    let _ = app.emit("stringnote-tray-tone", tone);
                } else if let Some(bpm) = id.strip_prefix("tray-bpm-").and_then(|bpm| bpm.parse::<i32>().ok()) {
                    let app = app.clone();
                    tauri::async_runtime::spawn(async move {
                        match app.state::<crate::backing::BackingState>().set_tray_bpm(bpm) {
                            Ok(status) => { let _ = app.emit("stringnote-metronome-changed", status); }
                            Err(error) => { reveal(&app); let _ = app.emit("stringnote-tray-error", error); }
                        }
                    });
                }
            }
        })
        .on_tray_icon_event(|icon, event| {
            if matches!(event, TrayIconEvent::Click {
                button: MouseButton::Left, button_state: MouseButtonState::Down, ..
            }) { reveal(icon.app_handle()); }
        });
    let icon = app.default_window_icon()
        .ok_or_else(|| tauri::Error::Io(std::io::Error::other("缺少托盘图标。")))?;
    builder = builder.icon(icon.clone());
    // Tauri registers the icon in its manager; keep our own handle for the process lifetime, too.
    let tray = builder.build(app)?;
    app.manage(tray);
    let state = app.state::<DesktopTray>();
    state.mark_available();
    update_close_label(app, state.hides_on_close());
    Ok(())
}

struct TrayMenuClose(tauri::menu::MenuItem<tauri::Wry>);

fn close_label(enabled: bool) -> &'static str {
    if enabled { "关闭窗口时隐藏到托盘 ✓" } else { "关闭窗口时隐藏到托盘" }
}

pub(in crate::platform) fn update_close_label(app: &AppHandle, enabled: bool) {
    use tauri::Manager;
    if let Some(menu) = app.try_state::<TrayMenuClose>() {
        let _ = menu.0.set_text(close_label(enabled));
    }
}

pub fn on_window_event(window: &tauri::Window, event: &WindowEvent) {
    if window.label() != "main" { return; }
    if let WindowEvent::CloseRequested { api, .. } = event {
        api.prevent_close();
        if window.try_state::<DesktopTray>().is_some_and(|state| state.hides_on_close())
            && window.hide().is_ok()
        {
            return;
        }
        request_exit(window.app_handle());
    }
}

#[cfg(test)]
mod tests {
    use super::ExitRequest;

    #[test]
    fn keeps_one_pending_token_and_refuses_stale_confirmations() {
        let mut requests = ExitRequest::default();
        let first = requests.request();
        assert_eq!(requests.request(), first);
        assert!(!requests.finish(first.wrapping_add(1)));
        assert!(requests.finish(first));
        assert!(!requests.finish(first));
        let retry = requests.request();
        assert_ne!(retry, first);
        assert!(!requests.finish(first));
        assert!(requests.finish(retry));
    }
}
