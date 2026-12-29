//! Backing track playback source lifecycle & Tauri commands.
//!
//! Handles opening/decoding the active score's backing track, preparing synchronized
//! click & guitar guide lanes on the shared backing output clock, and reporting
//! score/generation-tagged playback position so stale responses can never move a
//! newer song's playhead.

use super::{
    coordinator::BackingState,
    guide_cache::{GuideResolveContext, GuideVisit, SyncRequest},
    metronome::MetronomeStatus,
};
use serde::{Deserialize, Serialize};
use std::sync::{Arc, Mutex};
use stringnote_audio::{Playback, Track};
use stringnote_library::Library;
use stringnote_score::BackingMetadata;
use tauri::{AppHandle, Emitter, State};

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BackingInfo {
    pub(crate) bpm: i32,
    pub(crate) sync_offset: f64,
    pub(crate) loop_a: Option<f64>,
    pub(crate) loop_b: Option<f64>,
    pub(crate) speed_ratio: Option<f64>,
    pub(crate) track_name: String,
}

impl From<BackingMetadata> for BackingInfo {
    fn from(metadata: BackingMetadata) -> Self {
        Self {
            bpm: metadata.base_bpm,
            sync_offset: metadata.sync_offset_sec,
            loop_a: metadata.loop_a_sec,
            loop_b: metadata.loop_b_sec,
            speed_ratio: metadata
                .speed_ratio
                .filter(|speed| (0.5..=1.5).contains(speed)),
            track_name: metadata.original_file_name,
        }
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BackingPosition {
    pub(crate) score_id: Option<String>,
    pub(crate) generation: u32,
    pub(crate) position: f64,
    pub(crate) finished: bool,
    pub(crate) paused: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BackingStart {
    pub(crate) duration: f64,
    pub(crate) position: f64,
    pub(crate) guide_visits: Vec<GuideVisit>,
    pub(crate) guide_first_note: Option<f64>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BackingRequest {
    pub(crate) generation: u32,
    pub(crate) speed: f32,
    pub(crate) loop_range: Option<(f64, f64)>,
    pub(crate) volume: f32,
    pub(crate) sync: Option<SyncRequest>,
    pub(crate) paused: bool,
    pub(crate) position: Option<f64>,
}

impl BackingState {
    pub fn validate_loop_end_for(&self, score_id: &str, end: f64) -> Result<Option<()>, String> {
        let (audio, cached) = {
            let backing = self.0.lock().map_err(|error| error.to_string())?;
            if backing.score_id.as_deref() != Some(score_id) {
                return Ok(None);
            }
            (
                backing.audio.clone().ok_or("当前谱面没有伴奏。")?,
                backing.track.clone(),
            )
        };
        let track = match cached {
            Some(track) => track,
            None => Arc::new(
                Track::open(audio.as_path())
                    .map_err(|error| format!("已保存的伴奏无法播放，可更换音频。{error}"))?,
            ),
        };
        let duration = track.duration();
        {
            let mut backing = self.0.lock().map_err(|error| error.to_string())?;
            if backing.score_id.as_deref() == Some(score_id)
                && backing
                    .audio
                    .as_ref()
                    .is_some_and(|current| Arc::ptr_eq(current, &audio))
            {
                backing.track = Some(track);
            }
        }
        if end > duration {
            return Err("B 点不能超过伴奏时长。".into());
        }
        Ok(Some(()))
    }

    pub(super) fn track_duration_for(&self, expected_score_id: Option<&str>) -> Result<f64, String> {
        let (audio, cached) = {
            let backing = self.0.lock().map_err(|error| error.to_string())?;
            if let Some(expected) = expected_score_id {
                backing.ensure_score(expected)?;
            }
            (
                backing.audio.clone().ok_or("当前谱面没有伴奏。")?,
                backing.track.clone(),
            )
        };
        let track = match cached {
            Some(track) => track,
            None => Arc::new(
                Track::open(audio.as_path())
                    .map_err(|error| format!("已保存的伴奏无法播放，可更换音频。{error}"))?,
            ),
        };
        let duration = track.duration();
        let mut backing = self.0.lock().map_err(|error| error.to_string())?;
        if let Some(expected) = expected_score_id {
            backing.ensure_score(expected)?;
        }
        if !backing
            .audio
            .as_ref()
            .is_some_and(|current| Arc::ptr_eq(current, &audio))
        {
            return Err("伴奏已更换。".into());
        }
        backing.track = Some(track);
        Ok(duration)
    }

    pub(super) fn backing_position_for(
        &self,
        expected_score_id: Option<&str>,
        expected_generation: Option<u32>,
    ) -> Result<BackingPosition, String> {
        let backing = self.0.lock().map_err(|error| error.to_string())?;
        if let Some(expected) = expected_score_id {
            backing.ensure_score(expected)?;
        }
        if let Some(generation) = expected_generation {
            backing.backing_generation.check(generation)?;
            if backing.backing_playback_generation != generation {
                return Err(super::coordinator::PLAYBACK_CANCELLED.into());
            }
        }
        let playback = backing.playback.as_ref().ok_or("伴奏尚未开始播放。")?;
        Ok(BackingPosition {
            score_id: backing.score_id.clone(),
            generation: backing.backing_playback_generation,
            position: playback.position(),
            finished: playback.finished(),
            paused: playback.is_paused(),
        })
    }

    pub(super) fn seek_backing_for(
        &self,
        score_id: &str,
        owner: &str,
        generation: Option<u32>,
        seconds: f64,
    ) -> Result<(), String> {
        let playback = {
            let backing = self.0.lock().map_err(|error| error.to_string())?;
            backing.ensure_backing_owner(score_id, owner)?;
            if let Some(expected) = generation {
                backing.backing_generation.check(expected)?;
                if backing.backing_playback_generation != expected {
                    return Err(super::coordinator::PLAYBACK_CANCELLED.into());
                }
            }
            backing
                .backing_generation
                .check(backing.backing_playback_generation)?;
            Arc::clone(backing.playback.as_ref().ok_or("伴奏尚未开始播放。")?)
        };
        playback.seek(seconds)
    }
}

pub(crate) fn start_backing_for_state(
    state: &BackingState,
    library: &Mutex<Library>,
    request: BackingRequest,
) -> Result<(BackingStart, Option<MetronomeStatus>), String> {
    let BackingRequest {
        generation,
        speed,
        loop_range,
        volume,
        sync,
        paused,
        position,
    } = request;
    let (audio, cached, guide_cache) = {
        let backing = state.0.lock().map_err(|error| error.to_string())?;
        backing.backing_generation.check(generation)?;
        (
            backing.audio.clone().ok_or("当前谱面没有伴奏。")?,
            backing.track.clone(),
            Arc::clone(&backing.guide_cache),
        )
    };
    let track = match cached {
        Some(track) => track,
        None => Arc::new(
            Track::open(audio.as_path())
                .map_err(|error| format!("已保存的伴奏无法播放，可更换音频。{error}"))?,
        ),
    };
    if !(0.5..=1.5).contains(&speed) {
        return Err("播放速度须在 0.5× 至 1.5× 之间。".into());
    }
    let duration = track.duration();
    let range = loop_range.unwrap_or((0.0, duration));
    if !range.0.is_finite()
        || !range.1.is_finite()
        || range.0 < 0.0
        || range.1 > duration
        || (loop_range.is_some() && range.1 - range.0 < 0.1)
    {
        return Err("循环范围须在伴奏时长内，且至少相隔 0.1 秒。".into());
    }
    let (sync, guide_visits, guide_first_note, pending_lazy) = match sync {
        Some(request) => {
            let prepared = request.prepare(
                library,
                Arc::clone(&state.3),
                Some(GuideResolveContext {
                    speed,
                    range,
                    cache: &guide_cache,
                }),
            )?;
            (
                Some(prepared.sync),
                prepared.visits,
                prepared.first_note,
                prepared.pending_lazy,
            )
        }
        None => (None, Vec::new(), None, None),
    };
    state
        .0
        .lock()
        .map_err(|error| error.to_string())?
        .backing_generation
        .check(generation)?;
    let (playback, position) = Playback::start_backing_at(
        &state.1,
        &track,
        speed,
        loop_range,
        position,
        volume,
        sync,
        true,
    )?;
    let stopped_metro = {
        let mut backing = state.0.lock().map_err(|error| error.to_string())?;
        // Commit the new source and enforce cross-source coexistence atomically under this lock.
        backing.commit_backing(generation, playback, track, pending_lazy, paused)?
    };
    state.clear_audition()?;
    state.trigger_guide_if_audition_audible();
    Ok((
        BackingStart {
            duration,
            position,
            guide_visits,
            guide_first_note,
        },
        stopped_metro,
    ))
}

#[tauri::command(async)]
pub fn backing_duration(
    state: State<'_, BackingState>,
    score_id: Option<&str>,
) -> Result<f64, String> {
    state.track_duration_for(score_id)
}

#[tauri::command]
pub fn begin_backing(
    state: State<'_, BackingState>,
    score_id: &str,
    owner: &str,
    expected_generation: Option<u32>,
) -> Result<u32, String> {
    state
        .0
        .lock()
        .map_err(|error| error.to_string())?
        .claim_backing(score_id, owner, expected_generation)
}

#[tauri::command(async)]
pub fn start_backing(
    app: AppHandle,
    state: State<'_, BackingState>,
    library: State<'_, Mutex<Library>>,
    request: BackingRequest,
) -> Result<BackingStart, String> {
    let (started, stopped_metro) = start_backing_for_state(&state, &library, request)?;
    if let Some(status) = stopped_metro {
        let _ = app.emit("stringnote-metronome-changed", status);
        crate::platform::sync_tray_tooltip(&app);
    }
    Ok(started)
}

#[tauri::command]
pub fn set_backing_click_gain(state: State<'_, BackingState>, volume: f32) -> Result<(), String> {
    let backing = state.0.lock().map_err(|error| error.to_string())?;
    let playback = backing.playback.as_ref().ok_or("伴奏尚未开始播放。")?;
    playback.set_backing_click_gain(volume)
}

#[tauri::command]
pub fn set_backing_volume(state: State<'_, BackingState>, volume: f32) -> Result<(), String> {
    if !(0.0..=1.0).contains(&volume) {
        return Err("伴奏音量必须在 0 到 1 之间。".into());
    }
    let backing = state.0.lock().map_err(|error| error.to_string())?;
    if let Some(player) = &backing.playback {
        player.set_volume(volume)?;
    }
    Ok(())
}

#[tauri::command]
pub fn pause_backing(
    state: State<'_, BackingState>,
    paused: bool,
    generation: u32,
) -> Result<(), String> {
    let mut backing = state.0.lock().map_err(|error| error.to_string())?;
    backing.backing_generation.check(generation)?;
    // Any explicit user pause or manual resume clears transient-interruption auto-resume state.
    backing.clear_interruption_resume();
    let playback = backing.playback.as_ref().ok_or("伴奏尚未开始播放。")?;
    playback.set_paused(paused);
    backing.backing_playback_generation = generation;
    Ok(())
}

#[tauri::command]
pub fn stop_backing(
    state: State<'_, BackingState>,
    score_id: &str,
    owner: &str,
) -> Result<(), String> {
    state
        .0
        .lock()
        .map_err(|error| error.to_string())?
        .stop_backing_if_owner(score_id, owner);
    Ok(())
}

#[tauri::command(async)]
pub fn seek_backing(
    state: State<'_, BackingState>,
    score_id: &str,
    owner: &str,
    generation: Option<u32>,
    seconds: f64,
) -> Result<(), String> {
    state.seek_backing_for(score_id, owner, generation, seconds)
}

#[tauri::command]
pub fn backing_position(
    state: State<'_, BackingState>,
    score_id: Option<&str>,
    generation: Option<u32>,
) -> Result<BackingPosition, String> {
    state.backing_position_for(score_id, generation)
}
