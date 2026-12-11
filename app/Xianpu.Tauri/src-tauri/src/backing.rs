use serde::{Deserialize, Serialize};
use std::{
    path::PathBuf,
    sync::{Arc, Mutex},
};
use stringnote_audio::{AudioOutput, BackingSync, GuitarTone, Metronome, Playback, Track};
use stringnote_library::Library;
use stringnote_score::{BackingMetadata, Score, decode_json};
use tauri::State;

#[derive(Default)]
pub struct BackingState(Mutex<Backing>, AudioOutput);

#[derive(Default)]
struct Backing {
    audio: Option<Arc<PathBuf>>,
    track: Option<Arc<Track>>,
    playback: Option<Playback>,
    tab_preview: Option<Playback>,
    metronome: Option<Metronome>,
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
        let preview = Playback::preview_tab(&self.1, steps, bpm, tone)?;
        self.0
            .lock()
            .map_err(|error| error.to_string())?
            .tab_preview = Some(preview);
        Ok(())
    }

    pub fn replace(
        &self,
        audio: Option<PathBuf>,
        metadata: Option<BackingMetadata>,
    ) -> Result<Option<BackingInfo>, String> {
        let info = audio.as_ref().and(metadata).map(BackingInfo::from);
        *self.0.lock().map_err(|error| error.to_string())? = Backing {
            audio: audio.map(Arc::new),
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
            None => Arc::new(Track::open(audio.as_path())?),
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
pub fn start_metronome(
    state: State<'_, BackingState>,
    bpm: i32,
    beats: u8,
    volume: f32,
) -> Result<(), String> {
    let mut backing = state.0.lock().map_err(|error| error.to_string())?;
    backing.metronome = Some(state.1.metronome(bpm, beats, volume)?);
    Ok(())
}

#[tauri::command]
pub fn stop_metronome(state: State<'_, BackingState>) -> Result<(), String> {
    state.0.lock().map_err(|error| error.to_string())?.metronome = None;
    Ok(())
}

#[tauri::command]
pub fn set_metronome_volume(state: State<'_, BackingState>, volume: f32) -> Result<(), String> {
    let backing = state.0.lock().map_err(|error| error.to_string())?;
    if let Some(player) = &backing.metronome {
        player.set_volume(volume)?;
    }
    Ok(())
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

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SyncRequest {
    bpm: i32,
    offset: f64,
    click: Option<(u8, f32)>,
    guide: Option<GuideRequest>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BackingStart {
    duration: f64,
    guide_section: Option<usize>,
    guide_visits: Vec<GuideVisit>,
}

#[derive(Serialize)]
struct GuideVisit {
    bar: usize,
    start: f64,
    end: f64,
    columns: Vec<(f64, f64, f64, f64)>,
}

fn guide_visits(sync: &BackingSync) -> Vec<GuideVisit> {
    let Some((steps, _, _)) = &sync.guide else {
        return Vec::new();
    };
    let mut visits: Vec<GuideVisit> = Vec::new();
    let seconds_per_beat = 60.0 / f64::from(sync.bpm);
    let mut time = sync.offset;
    let mut previous = None;
    for step in steps {
        let end = time + step.quarter_beats * seconds_per_beat;
        let column = (time, end, step.columns.0, step.columns.1);
        if previous == Some(step.visit) {
            let visit = visits.last_mut().unwrap();
            visit.end = end;
            visit.columns.push(column);
        } else {
            visits.push(GuideVisit {
                bar: step.bar,
                start: time,
                end,
                columns: vec![column],
            });
            previous = Some(step.visit);
        }
        time = end;
    }
    visits
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct GuideRequest {
    score_id: String,
    revision: i64,
    section: usize,
    tone: String,
    volume: f32,
}

pub(super) fn guitar_tone(tone: &str) -> Result<GuitarTone, String> {
    match tone {
        "steel" => Ok(GuitarTone::Steel),
        "nylon" => Ok(GuitarTone::Nylon),
        "electric" => Ok(GuitarTone::Electric),
        other => Err(format!("不支持的吉他音色：{other}")),
    }
}

impl SyncRequest {
    fn prepare(self, library: &Mutex<Library>) -> Result<BackingSync, String> {
        let guide = if let Some(guide) = self.guide {
            let tone = guitar_tone(&guide.tone)?;
            let json = library
                .lock()
                .map_err(|error| error.to_string())?
                .export_score(&guide.score_id, guide.revision)
                .map_err(|error| error.to_string())?;
            let score: Score = decode_json(json.as_bytes()).map_err(|error| error.to_string())?;
            Some((score.tab_preview(guide.section)?, tone, guide.volume))
        } else {
            None
        };
        Ok(BackingSync {
            bpm: self.bpm,
            offset: self.offset,
            click: self.click,
            guide,
        })
    }
}

#[tauri::command(async)]
pub fn start_backing(
    state: State<'_, BackingState>,
    library: State<'_, Mutex<Library>>,
    speed: f32,
    loop_range: Option<(f64, f64)>,
    volume: Option<f32>,
    sync: Option<SyncRequest>,
    paused: Option<bool>,
) -> Result<BackingStart, String> {
    let (audio, cached) = {
        let backing = state.0.lock().map_err(|error| error.to_string())?;
        (
            backing.audio.clone().ok_or("当前谱面没有伴奏。")?,
            backing.track.clone(),
        )
    };
    let track = match cached {
        Some(track) => track,
        None => Arc::new(Track::open(audio.as_path())?),
    };
    let guide_section = sync
        .as_ref()
        .and_then(|sync| sync.guide.as_ref().map(|guide| guide.section));
    let sync = sync.map(|value| value.prepare(&library)).transpose()?;
    let guide_visits = sync.as_ref().map_or_else(Vec::new, guide_visits);
    let has_guide = sync.as_ref().is_some_and(|sync| sync.guide.is_some());
    let has_click = sync.as_ref().is_some_and(|sync| sync.click.is_some());
    let playback = Playback::start_backing(
        &state.1,
        &track,
        speed,
        loop_range,
        volume.unwrap_or(1.0),
        sync,
        paused.unwrap_or(false),
    )?;
    let mut backing = state.0.lock().map_err(|error| error.to_string())?;
    if !backing
        .audio
        .as_ref()
        .is_some_and(|current| Arc::ptr_eq(current, &audio))
    {
        return Err("伴奏已更换。".into());
    }
    backing.playback = Some(playback);
    if has_guide {
        backing.tab_preview = None;
    }
    if has_click {
        backing.metronome = None;
    }
    let duration = track.duration();
    backing.track = Some(track);
    Ok(BackingStart {
        duration,
        guide_section,
        guide_visits,
    })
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
