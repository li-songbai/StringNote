use super::BackingState;
use serde::Serialize;
use std::sync::atomic::Ordering;
use tauri::{AppHandle, Emitter, State};

#[derive(Copy, Clone)]
pub(super) struct MeterPreferences {
    pub(super) bpm: i32,
    pub(super) beats: u8,
    pub(super) volume: f32,
}

impl Default for MeterPreferences {
    fn default() -> Self {
        Self {
            bpm: 80,
            beats: 4,
            volume: 0.526,
        }
    }
}

#[derive(Copy, Clone, Serialize)]
pub struct MetronomeStatus {
    pub(crate) bpm: i32,
    pub(super) beats: u8,
    pub(super) volume: f32,
    pub(crate) playing: bool,
    pub(super) tray_preset: bool,
}

impl BackingState {
    #[cfg(target_os = "windows")]
    pub fn set_tray_bpm(&self, bpm: i32) -> Result<MetronomeStatus, String> {
        let mut backing = self.0.lock().map_err(|error| error.to_string())?;
        let MeterPreferences { beats, volume, .. } = backing.metro_prefs;
        if backing.metronome.is_some() {
            backing.metronome = Some(self.1.metronome(bpm, beats, volume)?);
        }
        backing.metro_prefs.bpm = bpm;
        backing.metro_preset_by_tray = true;
        Ok(backing.metro_status())
    }

    #[cfg(target_os = "windows")]
    pub fn toggle_tray_mute(&self) -> bool {
        self.1.toggle_mute()
    }

    #[cfg(target_os = "windows")]
    pub fn tray_audio_snapshot(&self) -> Result<(bool, i32, bool), String> {
        let backing = self.0.lock().map_err(|error| error.to_string())?;
        let status = backing.metro_status();
        Ok((status.playing, status.bpm, self.1.is_muted()))
    }

    #[cfg(target_os = "windows")]
    pub fn toggle_tray_metronome(&self) -> Result<MetronomeStatus, String> {
        let mut backing = self.0.lock().map_err(|error| error.to_string())?;
        if backing.metronome.take().is_some() {
            backing.metro_from_tray = false;
        } else {
            if backing.has_active_backing() {
                return Err("伴奏播放或暂停时，只能从练琴页开启同步节拍器。".into());
            }
            let MeterPreferences { bpm, beats, volume } = backing.metro_prefs;
            backing.metronome = Some(self.1.metronome(bpm, beats, volume)?);
            backing.metro_from_tray = true;
        }
        Ok(backing.metro_status())
    }
}

#[tauri::command]
pub fn metronome_status(state: State<'_, BackingState>) -> Result<MetronomeStatus, String> {
    Ok(state
        .0
        .lock()
        .map_err(|error| error.to_string())?
        .metro_status())
}

#[tauri::command]
pub fn start_metronome(
    app: AppHandle,
    state: State<'_, BackingState>,
    bpm: i32,
    beats: u8,
    volume: f32,
) -> Result<(), String> {
    let status = {
        let mut backing = state.0.lock().map_err(|error| error.to_string())?;
        if backing.has_active_backing() {
            return Err("伴奏播放或暂停时，请在练琴页控制同步节拍器。".into());
        }
        backing.metronome = Some(state.1.metronome(bpm, beats, volume)?);
        backing.metro_prefs = MeterPreferences { bpm, beats, volume };
        backing.metro_preset_by_tray = false;
        backing.metro_from_tray = false;
        backing.metro_status()
    };
    let _ = app.emit("stringnote-metronome-changed", status);
    crate::platform::sync_tray_tooltip(&app);
    Ok(())
}

#[tauri::command]
pub fn stop_metronome(app: AppHandle, state: State<'_, BackingState>) -> Result<(), String> {
    let status = {
        let mut backing = state.0.lock().map_err(|error| error.to_string())?;
        backing.metronome = None;
        backing.metro_from_tray = false;
        backing.metro_status()
    };
    let _ = app.emit("stringnote-metronome-changed", status);
    crate::platform::sync_tray_tooltip(&app);
    Ok(())
}

#[tauri::command]
pub fn release_score_metronome(app: AppHandle, state: State<'_, BackingState>) -> Result<(), String> {
    let mut backing = state.0.lock().map_err(|error| error.to_string())?;
    if !backing.metro_from_tray {
        backing.metronome = None;
    }
    drop(backing);
    crate::platform::sync_tray_tooltip(&app);
    Ok(())
}

#[tauri::command]
pub fn set_metronome_volume(state: State<'_, BackingState>, volume: f32) -> Result<(), String> {
    if !(0.0..=1.0).contains(&volume) {
        return Err("节拍器音量必须在 0 到 1 之间。".into());
    }
    let mut backing = state.0.lock().map_err(|error| error.to_string())?;
    if let Some(player) = &backing.metronome {
        player.set_volume(volume)?;
    }
    if let Some(preview) = backing.tab_preview.as_ref() {
        if let Some(click) = preview.click.as_ref() {
            click.click_gain.store(volume.to_bits(), Ordering::Relaxed);
        }
        if let Some(count_in_gain) = preview.count_in_gain.as_ref() {
            count_in_gain.store(volume.to_bits(), Ordering::Relaxed);
        }
    }
    backing.metro_prefs.volume = volume;
    Ok(())
}
