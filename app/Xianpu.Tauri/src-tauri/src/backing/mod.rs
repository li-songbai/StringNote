pub(crate) mod audition;
pub(crate) mod guide_cache;
pub(crate) mod metronome;
pub(crate) mod tab_preview;
#[cfg(test)]
mod tests;

pub use guide_cache::SyncRequest;
#[allow(unused_imports)]
pub use metronome::MetronomeStatus;
pub use tab_preview::{TabPreviewCacheKey, TabPreviewRequest};

use guide_cache::{CachedGuide, GuideResolveContext, GuideVisit, PendingLazyGuide};
use metronome::MeterPreferences;
use serde::{Deserialize, Serialize};
use std::{
    collections::VecDeque,
    path::PathBuf,
    sync::{
        Arc, Mutex,
        atomic::{AtomicU32, Ordering},
    },
};
use stringnote_audio::{AudioOutput, GuitarTone, Metronome, Playback, Track};
use stringnote_library::Library;
use stringnote_score::BackingMetadata;
use tab_preview::{TabPreview, TabPreviewCache};
#[cfg(target_os = "android")]
use tauri::{AppHandle, Emitter};
use tauri::State;

pub struct BackingState(
    Mutex<Backing>,
    AudioOutput,
    Mutex<AuditionSlot>,
    Arc<AtomicU32>,
);

#[derive(Default)]
struct AuditionSlot {
    generation: PlaybackGeneration,
    playback: Option<Playback>,
}

impl AuditionSlot {
    fn clear(&mut self) {
        self.generation.advance();
        self.playback = None;
    }
}

// A request reserves its generation before any asynchronous preparation. Cancellation
// and final publication both happen under the Backing lock on every platform.
#[derive(Default)]
struct PlaybackGeneration(u32);

const PLAYBACK_CANCELLED: &str = "播放操作已取消，请重新播放。";

impl PlaybackGeneration {
    fn advance(&mut self) -> u32 {
        self.0 = self.0.wrapping_add(1);
        self.0
    }

    fn check(&self, generation: u32) -> Result<(), String> {
        if self.0 == generation {
            Ok(())
        } else {
            Err(PLAYBACK_CANCELLED.into())
        }
    }
}

#[cfg(target_os = "android")]
impl BackingState {
    pub(crate) fn backing_finished(&self) -> Option<bool> {
        self.0.lock().ok()?.playback.as_deref().map(Playback::finished)
    }

    pub(crate) fn pause_for_background(
        &self,
        app: &AppHandle,
        keep_backing: bool,
    ) -> Result<Option<f64>, String> {
        let (position, status) = {
            let mut state = self.0.lock().map_err(|error| error.to_string())?;
            let position = state.interrupt(keep_backing);
            state.metronome = None;
            (position, state.metro_status())
        };
        self.2.lock().map_err(|error| error.to_string())?.clear();
        let _ = app.emit("stringnote-metronome-changed", status);
        Ok(position)
    }
}

impl Default for BackingState {
    fn default() -> Self {
        Self(
            Mutex::default(),
            AudioOutput::default(),
            Mutex::default(),
            Arc::new(AtomicU32::new(0.596_f32.to_bits())),
        )
    }
}

#[tauri::command(async)]
pub fn warmup_audio_output(state: State<'_, BackingState>) -> Result<(), String> {
    #[cfg(target_os = "android")]
    {
        let _ = state;
        return Ok(());
    }
    #[cfg(not(target_os = "android"))]
    {
        state.1.warmup()
    }
}

const MAX_RECENT_DELETED_SCORES: usize = 64;

#[derive(Default)]
struct Backing {
    activation_seq: u64,
    native_activation_epoch: u64,
    deleted_score_ids: VecDeque<String>,
    backing_generation: PlaybackGeneration,
    backing_owner: Option<String>,
    tab_generation: PlaybackGeneration,
    score_id: Option<String>,
    audio: Option<Arc<PathBuf>>,
    track: Option<Arc<Track>>,
    playback: Option<Arc<Playback>>,
    backing_playback_generation: u32,
    guide_cache: Arc<Mutex<Vec<CachedGuide>>>,
    tab_preview_cache: Arc<TabPreviewCache>,
    pending_guide: Option<PendingLazyGuide>,
    tab_preview: Option<TabPreview>,
    metronome: Option<Metronome>,
    metro_prefs: MeterPreferences,
    metro_from_tray: bool,
    metro_preset_by_tray: bool,
}

impl Backing {
    fn metro_status(&self) -> MetronomeStatus {
        let MeterPreferences { bpm, beats, volume } = self.metro_prefs;
        MetronomeStatus {
            bpm,
            beats,
            volume,
            playing: self.metronome.is_some(),
            tray_preset: self.metro_preset_by_tray,
        }
    }

    fn has_active_backing(&self) -> bool {
        self.playback.as_ref().is_some_and(|playback| !playback.finished())
    }

    fn ensure_score(&self, score_id: &str) -> Result<(), String> {
        if self.score_id.as_deref() == Some(score_id) {
            Ok(())
        } else {
            Err(PLAYBACK_CANCELLED.into())
        }
    }

    fn stop_tab_preview(&mut self) {
        self.tab_generation.advance();
        self.tab_preview = None;
    }

    fn ensure_backing_owner(&self, score_id: &str, owner: &str) -> Result<(), String> {
        self.ensure_score(score_id)?;
        if self.backing_owner.as_deref() == Some(owner) {
            Ok(())
        } else {
            Err(PLAYBACK_CANCELLED.into())
        }
    }

    fn claim_backing(
        &mut self,
        score_id: &str,
        owner: &str,
        expected_generation: Option<u32>,
    ) -> Result<u32, String> {
        self.ensure_score(score_id)?;
        if let Some(generation) = expected_generation {
            self.ensure_backing_owner(score_id, owner)?;
            self.backing_generation.check(generation)?;
        }
        self.backing_owner = Some(owner.into());
        Ok(self.backing_generation.advance())
    }

    fn stop_backing_if_owner(&mut self, score_id: &str, owner: &str) {
        if self.ensure_backing_owner(score_id, owner).is_ok() {
            self.backing_generation.advance();
            self.backing_owner = None;
            self.playback = None;
            self.pending_guide = None;
        }
    }

    #[cfg(any(target_os = "android", test))]
    fn interrupt(&mut self, keep_backing: bool) -> Option<f64> {
        self.stop_tab_preview();
        if keep_backing {
            return None;
        }
        self.backing_generation.advance();
        self.playback.as_ref().map(|player| {
            player.set_paused(true);
            player.position()
        })
    }

    fn record_deleted_score(&mut self, score_id: &str) {
        if self.deleted_score_ids.iter().any(|existing| existing == score_id) {
            return;
        }
        if self.deleted_score_ids.len() >= MAX_RECENT_DELETED_SCORES {
            self.deleted_score_ids.pop_front();
        }
        self.deleted_score_ids.push_back(score_id.to_string());
    }

    fn is_deleted_score(&self, score_id: &str) -> bool {
        self.deleted_score_ids.iter().any(|existing| existing == score_id)
    }

    fn reset_for(&mut self, score_id: Option<String>, audio: Option<PathBuf>) {
        self.reset_for_with_cache(score_id, audio, false);
    }

    fn reset_for_with_cache(
        &mut self,
        score_id: Option<String>,
        audio: Option<PathBuf>,
        clear_guide_cache: bool,
    ) {
        let activation_seq = self.activation_seq;
        let native_activation_epoch = self.native_activation_epoch.wrapping_add(1);
        let deleted_score_ids = std::mem::take(&mut self.deleted_score_ids);
        let metro_prefs = self.metro_prefs;
        let metro_from_tray = self.metro_from_tray;
        let metro_preset_by_tray = self.metro_preset_by_tray;
        let metronome = if metro_from_tray {
            self.metronome.take()
        } else {
            None
        };
        let keep_cache = !clear_guide_cache && score_id.is_some() && self.score_id == score_id;
        let guide_cache = if keep_cache {
            Arc::clone(&self.guide_cache)
        } else {
            Arc::default()
        };
        let tab_preview_cache = Arc::clone(&self.tab_preview_cache);
        *self = Backing {
            activation_seq,
            native_activation_epoch,
            deleted_score_ids,
            backing_generation: PlaybackGeneration(self.backing_generation.advance()),
            tab_generation: PlaybackGeneration(self.tab_generation.advance()),
            score_id,
            audio: audio.map(Arc::new),
            guide_cache,
            tab_preview_cache,
            metro_prefs,
            metro_from_tray,
            metro_preset_by_tray,
            metronome,
            ..Backing::default()
        };
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BackingInfo {
    bpm: i32,
    sync_offset: f64,
    loop_a: Option<f64>,
    loop_b: Option<f64>,
    speed_ratio: Option<f64>,
    track_name: String,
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

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ActiveScoreSnapshot {
    pub score_id: Option<String>,
    pub activation_seq: u64,
    pub native_epoch: u64,
}

#[tauri::command]
pub fn active_playback_score(state: State<'_, BackingState>) -> Result<ActiveScoreSnapshot, String> {
    state.active_score_snapshot()
}

impl BackingState {
    pub fn active_score_snapshot(&self) -> Result<ActiveScoreSnapshot, String> {
        let backing = self.0.lock().map_err(|error| error.to_string())?;
        Ok(ActiveScoreSnapshot {
            score_id: backing.score_id.clone(),
            activation_seq: backing.activation_seq,
            native_epoch: backing.native_activation_epoch,
        })
    }

    pub fn is_activation_stale(&self, activation_seq: Option<u64>) -> Result<bool, String> {
        let Some(seq) = activation_seq else {
            return Ok(false);
        };
        let backing = self.0.lock().map_err(|error| error.to_string())?;
        Ok(seq <= backing.activation_seq)
    }

    pub fn activate_with_seq(
        &self,
        score_id: String,
        audio: Option<PathBuf>,
        metadata: Option<BackingMetadata>,
        activation_seq: Option<u64>,
    ) -> Result<(Option<BackingInfo>, bool), String> {
        let info = audio.as_ref().and(metadata).map(BackingInfo::from);
        let activated = {
            let mut backing = self.0.lock().map_err(|error| error.to_string())?;
            if backing.is_deleted_score(&score_id) {
                false
            } else if let Some(seq) = activation_seq {
                if seq <= backing.activation_seq {
                    false
                } else {
                    backing.activation_seq = seq;
                    backing.reset_for(Some(score_id), audio);
                    true
                }
            } else {
                backing.reset_for(Some(score_id), audio);
                true
            }
        };
        if activated {
            self.2.lock().map_err(|error| error.to_string())?.clear();
        }
        Ok((info, activated))
    }

    pub fn refresh_if_score(
        &self,
        score_id: &str,
        audio: Option<PathBuf>,
        metadata: Option<BackingMetadata>,
    ) -> Result<(Option<BackingInfo>, bool), String> {
        let info = audio.as_ref().and(metadata).map(BackingInfo::from);
        let refreshed = {
            let mut backing = self.0.lock().map_err(|error| error.to_string())?;
            if backing.score_id.as_deref() == Some(score_id) && !backing.is_deleted_score(score_id) {
                backing.reset_for_with_cache(Some(score_id.to_string()), audio, true);
                true
            } else {
                false
            }
        };
        if refreshed {
            self.2.lock().map_err(|error| error.to_string())?.clear();
        }
        Ok((info, refreshed))
    }

    pub fn clear_for_library_restore(&self, activation_seq: Option<u64>) -> Result<(), String> {
        {
            let mut backing = self.0.lock().map_err(|error| error.to_string())?;
            if let Some(seq) = activation_seq
                && seq > backing.activation_seq
            {
                backing.activation_seq = seq;
            }
            backing.deleted_score_ids.clear();
            backing.reset_for(None, None);
        }
        self.2.lock().map_err(|error| error.to_string())?.clear();
        Ok(())
    }

    #[cfg(test)]
    pub fn replace(
        &self,
        score_id: Option<String>,
        audio: Option<PathBuf>,
        metadata: Option<BackingMetadata>,
    ) -> Result<Option<BackingInfo>, String> {
        let info = audio.as_ref().and(metadata).map(BackingInfo::from);
        {
            let mut backing = self.0.lock().map_err(|error| error.to_string())?;
            backing.reset_for(score_id, audio);
        }
        self.2.lock().map_err(|error| error.to_string())?.clear();
        Ok(info)
    }

    pub fn clear_if_score(&self, score_id: &str) -> Result<bool, String> {
        let cleared = {
            let mut backing = self.0.lock().map_err(|error| error.to_string())?;
            backing.record_deleted_score(score_id);
            if backing.score_id.as_deref() == Some(score_id) {
                backing.reset_for(None, None);
                true
            } else {
                false
            }
        };
        if cleared {
            self.2.lock().map_err(|error| error.to_string())?.clear();
        }
        Ok(cleared)
    }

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

    fn track_duration(&self) -> Result<f64, String> {
        let (audio, cached) = {
            let backing = self.0.lock().map_err(|error| error.to_string())?;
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
}

#[tauri::command(async)]
pub fn backing_duration(state: State<'_, BackingState>) -> Result<f64, String> {
    state.track_duration()
}

pub(crate) fn guitar_tone(tone: &str) -> Result<GuitarTone, String> {
    match tone {
        "steel" => Ok(GuitarTone::Steel),
        "nylon" => Ok(GuitarTone::Nylon),
        "electric" => Ok(GuitarTone::Electric),
        "overdrive" => Ok(GuitarTone::Overdrive),
        other => Err(format!("不支持的吉他音色：{other}")),
    }
}

#[derive(Serialize)]
pub struct BackingPosition {
    position: f64,
    finished: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BackingStart {
    duration: f64,
    position: f64,
    guide_visits: Vec<GuideVisit>,
    guide_first_note: Option<f64>,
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

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BackingRequest {
    generation: u32,
    speed: f32,
    loop_range: Option<(f64, f64)>,
    volume: f32,
    sync: Option<SyncRequest>,
    paused: bool,
    position: Option<f64>,
}

#[tauri::command(async)]
pub fn start_backing(
    state: State<'_, BackingState>,
    library: State<'_, Mutex<Library>>,
    request: BackingRequest,
) -> Result<BackingStart, String> {
    start_backing_for_state(&state, &library, request)
}

fn start_backing_for_state(
    state: &BackingState,
    library: &Mutex<Library>,
    request: BackingRequest,
) -> Result<BackingStart, String> {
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
    let mut backing = state.0.lock().map_err(|error| error.to_string())?;
    backing.backing_generation.check(generation)?;
    // Commit the new source and its initial position as one operation. A focus
    // loss between preparation and commit invalidates the request under this lock.
    backing.metronome = None;
    backing.metro_from_tray = false;
    backing.stop_tab_preview();
    backing.playback = None;
    backing.pending_guide = pending_lazy;
    if !paused {
        playback.set_paused(false);
    }
    backing.playback = Some(Arc::new(playback));
    backing.backing_playback_generation = generation;
    backing.track = Some(track);
    let trigger_lazy = backing.pending_guide.is_some()
        && f32::from_bits(state.3.load(Ordering::Relaxed)) > 0.0;
    drop(backing);
    if trigger_lazy {
        state.trigger_pending_guide_if_needed();
    }
    Ok(BackingStart {
        duration,
        position,
        guide_visits,
        guide_first_note,
    })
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
    let backing = state.0.lock().map_err(|error| error.to_string())?;
    backing.backing_generation.check(generation)?;
    let playback = backing.playback.as_ref().ok_or("伴奏尚未开始播放。")?;
    playback.set_paused(paused);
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
    seconds: f64,
) -> Result<(), String> {
    let playback = {
        let backing = state.0.lock().map_err(|error| error.to_string())?;
        backing.ensure_backing_owner(score_id, owner)?;
        backing
            .backing_generation
            .check(backing.backing_playback_generation)?;
        Arc::clone(backing.playback.as_ref().ok_or("伴奏尚未开始播放。")?)
    };
    playback.seek(seconds)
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
