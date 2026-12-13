use serde::Serialize;
use std::{fs, path::PathBuf, sync::atomic::{AtomicBool, Ordering}};
use tauri::State;

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TrayStatus {
    available: bool,
    close_to_tray: bool,
    practice_fullscreen: bool,
}

pub struct DesktopTray {
    config: PathBuf,
    available: AtomicBool,
    close_to_tray: AtomicBool,
}

impl DesktopTray {
    pub fn load(config: PathBuf) -> Self {
        let enabled = fs::read(config.join("close-to-tray")).is_ok_and(|bytes| bytes == b"1");
        Self { config, available: AtomicBool::new(false), close_to_tray: AtomicBool::new(enabled) }
    }
    #[cfg(target_os = "windows")]
    pub(super) fn mark_available(&self) {
        self.available.store(true, Ordering::Release);
    }
    #[cfg(target_os = "windows")]
    pub(super) fn hides_on_close(&self) -> bool {
        self.status().close_to_tray
    }
    fn status(&self) -> TrayStatus {
        let available = self.available.load(Ordering::Acquire);
        TrayStatus { available, close_to_tray: available && self.close_to_tray.load(Ordering::Acquire),
            practice_fullscreen: cfg!(target_os = "windows") }
    }
    pub(super) fn set_hides_on_close(&self, enabled: bool) -> Result<TrayStatus, String> {
        if !self.available.load(Ordering::Acquire) { return Err("系统托盘不可用。".into()); }
        fs::create_dir_all(&self.config).map_err(|error| error.to_string())?;
        fs::write(self.config.join("close-to-tray"), if enabled { b"1" } else { b"0" })
            .map_err(|error| error.to_string())?;
        self.close_to_tray.store(enabled, Ordering::Release);
        Ok(self.status())
    }
}

#[tauri::command]
pub fn desktop_tray_status(state: State<'_, DesktopTray>) -> TrayStatus { state.status() }

#[tauri::command]
pub fn set_close_to_tray(app: tauri::AppHandle, state: State<'_, DesktopTray>, enabled: bool) -> Result<TrayStatus, String> {
    let status = state.set_hides_on_close(enabled)?;
    super::update_tray_close_label(&app, enabled);
    Ok(status)
}

