use super::super::tray::DesktopTray;
use serde::Serialize;
use std::{sync::{Mutex, OnceLock}, time::{Duration, Instant}};
use tauri::{AppHandle, Emitter, LogicalSize, Manager, PhysicalPosition, WebviewUrl, WebviewWindow, WebviewWindowBuilder, WindowEvent};

const EXIT_REQUEST: &str = "stringnote-windows-exit-request";
const TRAY_MENU_LABEL: &str = "tray-menu";
const TRAY_MENU_SYNC: &str = "stringnote-tray-menu-sync";
const TRAY_MENU_WIDTH: f64 = 256.0;
const TRAY_MENU_HEIGHT: f64 = 332.0;
const TRAY_BLUR_DEBOUNCE: Duration = Duration::from_millis(220);

fn blur_hide_slot() -> &'static Mutex<Option<Instant>> {
    static LAST_BLUR_HIDE: OnceLock<Mutex<Option<Instant>>> = OnceLock::new();
    LAST_BLUR_HIDE.get_or_init(|| Mutex::new(None))
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct TrayMenuState {
    pub metronome_playing: bool,
    pub metronome_bpm: i32,
    pub muted: bool,
}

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
    hide_tray_menu(app);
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
    let accepted = app.state::<DesktopExit>().0.lock().map(|mut request| request.finish(token)).map_err(|error| error.to_string())?;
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

fn hide_tray_menu(app: &AppHandle) {
    if let Some(popup) = app.get_webview_window(TRAY_MENU_LABEL) {
        let _ = popup.hide();
    }
}

fn update_tray_tooltip(app: &AppHandle, state: &TrayMenuState) {
    let tip = if state.muted {
        "弦笺 · 全局静音中".to_string()
    } else if state.metronome_playing {
        format!("弦笺 · 节拍器运行中 ({} BPM)", state.metronome_bpm)
    } else {
        "弦笺 · StringNote".to_string()
    };
    if let Some(tray) = app.tray_by_id("stringnote-desktop") {
        let _ = tray.set_tooltip(Some(&tip));
    }
}

pub(in crate::platform) fn menu_state(app: &AppHandle) -> Result<TrayMenuState, String> {
    let (metronome_playing, metronome_bpm, muted) =
        app.state::<crate::backing::BackingState>().tray_audio_snapshot()?;
    Ok(TrayMenuState { metronome_playing, metronome_bpm, muted })
}

fn ensure_tray_menu_window(app: &AppHandle) -> tauri::Result<WebviewWindow> {
    if let Some(existing) = app.get_webview_window(TRAY_MENU_LABEL) {
        return Ok(existing);
    }
    WebviewWindowBuilder::new(app, TRAY_MENU_LABEL, WebviewUrl::App("index.html?tray=1".into()))
        .title("弦笺托盘")
        .inner_size(TRAY_MENU_WIDTH, TRAY_MENU_HEIGHT)
        .decorations(false)
        .resizable(false)
        .skip_taskbar(true)
        .always_on_top(true)
        .shadow(true)
        .visible(false)
        .build()
}

fn clamp_popup_position(
    anchor: (i32, i32),
    popup: (i32, i32),
    work: (i32, i32, i32, i32),
    margin: i32,
) -> (i32, i32) {
    let (anchor_x, anchor_y) = anchor;
    let (popup_w, popup_h) = popup;
    let (work_x, work_y, work_w, work_h) = work;
    let min_x = work_x + margin;
    let max_x = (work_x + work_w - popup_w - margin).max(min_x);
    let x = (anchor_x - popup_w / 2).clamp(min_x, max_x);

    let min_y = work_y + margin;
    let max_y = (work_y + work_h - popup_h - margin).max(min_y);
    let y = if anchor_y >= work_y + work_h {
        // Bottom taskbar (standard Windows layout): float cleanly above the work-area edge.
        max_y
    } else if anchor_y <= work_y {
        // Top taskbar.
        min_y
    } else {
        (anchor_y - popup_h - margin).clamp(min_y, max_y)
    };
    (x, y)
}

pub(in crate::platform) fn sync_tooltip(app: &AppHandle) {
    if let Ok(state) = menu_state(app) {
        update_tray_tooltip(app, &state);
    }
}

fn toggle_tray_menu(app: &AppHandle, anchor: PhysicalPosition<f64>) {
    let Ok(popup) = ensure_tray_menu_window(app) else {
        reveal(app);
        return;
    };
    if popup.is_visible().unwrap_or(false) {
        let _ = popup.hide();
        return;
    }
    if let Ok(mut last) = blur_hide_slot().lock()
        && let Some(at) = last.take()
        && at.elapsed() < TRAY_BLUR_DEBOUNCE
    {
        return;
    }
    let monitor = app
        .monitor_from_point(anchor.x, anchor.y)
        .ok()
        .flatten()
        .or_else(|| popup.current_monitor().ok().flatten())
        .or_else(|| app.primary_monitor().ok().flatten());
    // Compute physical size from the target monitor's DPI so moving across mixed-DPI
    // monitors never clamps against the previous monitor's stale scale factor.
    let scale = monitor
        .as_ref()
        .map(|mon| mon.scale_factor())
        .unwrap_or_else(|| popup.scale_factor().unwrap_or(1.0));
    let popup_w = (TRAY_MENU_WIDTH * scale).round() as i32;
    let popup_h = (TRAY_MENU_HEIGHT * scale).round() as i32;
    let margin = (8.0 * scale).round() as i32;
    let (x, y) = if let Some(mon) = monitor {
        let work = mon.work_area();
        clamp_popup_position(
            (anchor.x.round() as i32, anchor.y.round() as i32),
            (popup_w, popup_h),
            (work.position.x, work.position.y, work.size.width as i32, work.size.height as i32),
            margin,
        )
    } else {
        (anchor.x.round() as i32 - popup_w / 2, anchor.y.round() as i32 - popup_h - margin)
    };
    let _ = popup.set_position(PhysicalPosition::new(x, y));
    let _ = popup.set_size(LogicalSize::new(TRAY_MENU_WIDTH, TRAY_MENU_HEIGHT));
    if let Ok(state) = menu_state(app) {
        let _ = app.emit_to(TRAY_MENU_LABEL, TRAY_MENU_SYNC, state);
    }
    let _ = popup.show();
    let _ = popup.set_focus();
}

pub(in crate::platform) fn menu_action(app: &AppHandle, action: &str, value: Option<&str>) -> Result<TrayMenuState, String> {
    match action {
        "hide" => {
            hide_tray_menu(app);
        }
        "show" => {
            hide_tray_menu(app);
            reveal(app);
        }
        "tuner" => {
            hide_tray_menu(app);
            reveal(app);
            let _ = app.emit("stringnote-tray-tuner", ());
        }
        "settings" => {
            hide_tray_menu(app);
            reveal(app);
            let _ = app.emit("stringnote-tray-settings", ());
        }
        "workspace" => {
            hide_tray_menu(app);
            reveal(app);
            if let Some(mode) = value.filter(|m| matches!(*m, "compose" | "practice" | "drill" | "theory")) {
                let _ = app.emit("stringnote-tray-workspace", mode);
            }
        }
        "tick" => {
            let status = app.state::<crate::backing::BackingState>().toggle_tray_metronome()?;
            let _ = app.emit("stringnote-metronome-changed", status);
        }
        "bpm" => {
            let bpm = value
                .and_then(|v| v.parse::<i32>().ok())
                .ok_or_else(|| "速度数值无效。".to_string())?
                .clamp(30, 240);
            let status = app.state::<crate::backing::BackingState>().set_tray_bpm(bpm)?;
            let _ = app.emit("stringnote-metronome-changed", status);
        }
        "mute" => {
            let muted = app.state::<crate::backing::BackingState>().toggle_tray_mute();
            let _ = app.emit("stringnote-tray-mute", muted);
        }
        "quit" => {
            request_exit(app);
        }
        _ => return Err("未知的托盘操作。".into()),
    }
    let state = menu_state(app)?;
    update_tray_tooltip(app, &state);
    Ok(state)
}

pub fn setup(app: &AppHandle) -> tauri::Result<()> {
    use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
    // Pre-create hidden tray popover so right-click responds immediately.
    let _ = ensure_tray_menu_window(app);
    let icon = app
        .default_window_icon()
        .ok_or_else(|| tauri::Error::Io(std::io::Error::other("缺少托盘图标。")))?;
    let tray = TrayIconBuilder::with_id("stringnote-desktop")
        .tooltip("弦笺 · StringNote")
        .icon(icon.clone())
        .on_tray_icon_event(|icon, event| match event {
            TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } => {
                hide_tray_menu(icon.app_handle());
                reveal(icon.app_handle());
            }
            TrayIconEvent::Click {
                button: MouseButton::Right,
                button_state: MouseButtonState::Up,
                position,
                ..
            } => {
                toggle_tray_menu(icon.app_handle(), position);
            }
            _ => {}
        })
        .build(app)?;
    // Tauri registers the icon in its manager; keep our own handle for the process lifetime, too.
    app.manage(tray);
    app.state::<DesktopTray>().mark_available();
    Ok(())
}

pub(in crate::platform) fn update_close_label(_app: &AppHandle, _enabled: bool) {
    // Close-to-tray preference now lives directly in Settings -> General & Appearance.
}

pub fn on_window_event(window: &tauri::Window, event: &WindowEvent) {
    if window.label() == TRAY_MENU_LABEL {
        match event {
            WindowEvent::Focused(false) => {
                if window.is_visible().unwrap_or(false)
                    && let Ok(mut last) = blur_hide_slot().lock()
                {
                    *last = Some(Instant::now());
                }
                let _ = window.hide();
            }
            WindowEvent::CloseRequested { api, .. } => {
                api.prevent_close();
                let _ = window.hide();
            }
            _ => {}
        }
        return;
    }
    if window.label() != "main" {
        return;
    }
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
    use super::{clamp_popup_position, ExitRequest};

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

    #[test]
    fn clamps_tray_popover_inside_monitor_work_area() {
        // Bottom-right tray icon on 1920x1080 with 48px taskbar (work height 1032)
        let (x, y) = clamp_popup_position((1890, 1056), (256, 332), (0, 0, 1920, 1032), 8);
        assert_eq!(x, 1920 - 256 - 8);
        assert_eq!(y, 1032 - 332 - 8);

        // Top taskbar
        let (tx, ty) = clamp_popup_position((1600, 20), (256, 332), (0, 48, 1920, 1032), 8);
        assert_eq!(tx, 1600 - 128);
        assert_eq!(ty, 48 + 8);
    }
}
