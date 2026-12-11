use serde::Serialize;
use std::sync::{Arc, Mutex};
use stringnote_audio::{GuitarTone, Playback, Track};
use stringnote_score::BackingMetadata;
use tauri::State;

#[derive(Default)]
pub struct BackingState(Mutex<Backing>);

#[derive(Default)]
struct Backing {
    audio: Option<Arc<[u8]>>,
    track: Option<Arc<Track>>,
    playback: Option<Playback>,
    tab_preview: Option<Playback>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BackingInfo {
    bpm: i32,
    sync_offset: f64,
    loop_a: Option<f64>,
    loop_b: Option<f64>,
}

impl From<BackingMetadata> for BackingInfo {
    fn from(metadata: BackingMetadata) -> Self {
        Self {
            bpm: metadata.base_bpm,
            sync_offset: metadata.sync_offset_sec,
            loop_a: metadata.loop_a_sec,
            loop_b: metadata.loop_b_sec,
        }
    }
}

impl BackingState {
    pub fn start_tab_preview(
        &self,
        steps: Vec<stringnote_score::TabPlaybackStep>,
        bpm: i32,
        tone: GuitarTone,
    ) -> Result<(), String> {
        let preview = Playback::preview_tab(
            steps
                .into_iter()
                .map(|step| (step.quarter_beats, step.pitches)),
            bpm,
            tone,
        )?;
        self.0
            .lock()
            .map_err(|error| error.to_string())?
            .tab_preview = Some(preview);
        Ok(())
    }

    pub fn replace(
        &self,
        audio: Option<Vec<u8>>,
        metadata: Option<BackingMetadata>,
    ) -> Result<Option<BackingInfo>, String> {
        self.replace_with_track(audio, metadata, None)
    }

    pub fn replace_with_track(
        &self,
        audio: Option<Vec<u8>>,
        metadata: Option<BackingMetadata>,
        track: Option<Arc<Track>>,
    ) -> Result<Option<BackingInfo>, String> {
        let info = audio.as_ref().and(metadata).map(BackingInfo::from);
        *self.0.lock().map_err(|error| error.to_string())? = Backing {
            audio: audio.map(Arc::from),
            track,
            ..Backing::default()
        };
        Ok(info)
    }

    pub fn validate_loop_end(&self, end: f64) -> Result<(), String> {
        let (audio, cached) = {
            let backing = self.0.lock().map_err(|error| error.to_string())?;
            (
                backing.audio.clone().ok_or("当前谱面没有伴奏。")?,
                backing.track.clone(),
            )
        };
        let track = match cached {
            Some(track) => track,
            None => Arc::new(Track::decode(Arc::clone(&audio))?),
        };
        if end > track.duration() {
            return Err("B 点不能超过伴奏时长。".into());
        }
        let mut backing = self.0.lock().map_err(|error| error.to_string())?;
        if !backing
            .audio
            .as_ref()
            .is_some_and(|current| Arc::ptr_eq(current, &audio))
        {
            return Err("伴奏已更换。".into());
        }
        backing.track = Some(track);
        Ok(())
    }
}

#[tauri::command]
pub fn stop_tab_preview(state: State<'_, BackingState>) -> Result<(), String> {
    state
        .0
        .lock()
        .map_err(|error| error.to_string())?
        .tab_preview = None;
    Ok(())
}

#[tauri::command]
pub fn tab_preview_finished(state: State<'_, BackingState>) -> Result<bool, String> {
    let mut backing = state.0.lock().map_err(|error| error.to_string())?;
    let finished = backing.tab_preview.as_ref().is_none_or(Playback::finished);
    if finished {
        backing.tab_preview = None;
    }
    Ok(finished)
}

#[derive(Serialize)]
pub struct BackingPosition {
    position: f64,
    finished: bool,
}

#[tauri::command(async)]
pub fn start_backing(
    state: State<'_, BackingState>,
    speed: f32,
    loop_range: Option<(f64, f64)>,
    volume: Option<f32>,
) -> Result<f64, String> {
    let (audio, cached) = {
        let backing = state.0.lock().map_err(|error| error.to_string())?;
        (
            backing.audio.clone().ok_or("当前谱面没有伴奏。")?,
            backing.track.clone(),
        )
    };
    let track = match cached {
        Some(track) => track,
        None => Arc::new(Track::decode(Arc::clone(&audio))?),
    };
    let prepared = track.prepare(speed, loop_range)?;
    let mut backing = state.0.lock().map_err(|error| error.to_string())?;
    if !backing
        .audio
        .as_ref()
        .is_some_and(|current| Arc::ptr_eq(current, &audio))
    {
        return Err("伴奏已更换。".into());
    }
    backing.playback = None;
    backing.playback = Some(Playback::start(prepared, volume.unwrap_or(1.0))?);
    let duration = track.duration();
    backing.track = Some(track);
    Ok(duration)
}

#[tauri::command]
pub fn set_backing_volume(state: State<'_, BackingState>, volume: f32) -> Result<(), String> {
    let backing = state.0.lock().map_err(|error| error.to_string())?;
    backing
        .playback
        .as_ref()
        .ok_or("伴奏尚未开始播放。")?
        .set_volume(volume)
}

#[tauri::command]
pub fn pause_backing(state: State<'_, BackingState>, paused: bool) -> Result<(), String> {
    let backing = state.0.lock().map_err(|error| error.to_string())?;
    let playback = backing.playback.as_ref().ok_or("伴奏尚未开始播放。")?;
    playback.set_paused(paused);
    Ok(())
}

#[tauri::command]
pub fn stop_backing(state: State<'_, BackingState>) -> Result<(), String> {
    state.0.lock().map_err(|error| error.to_string())?.playback = None;
    Ok(())
}

#[tauri::command(async)]
pub fn seek_backing(state: State<'_, BackingState>, seconds: f64) -> Result<(), String> {
    let backing = state.0.lock().map_err(|error| error.to_string())?;
    backing
        .playback
        .as_ref()
        .ok_or("伴奏尚未开始播放。")?
        .seek(seconds)
}

#[tauri::command]
pub fn backing_position(state: State<'_, BackingState>) -> Result<BackingPosition, String> {
    let backing = state.0.lock().map_err(|error| error.to_string())?;
    let playback = backing.playback.as_ref().ok_or("伴奏尚未开始播放。")?;
    Ok(BackingPosition {
        position: playback.position(),
        finished: playback.finished(),
    })
}
