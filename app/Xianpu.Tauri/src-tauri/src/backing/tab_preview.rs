use super::{BackingState, guitar_tone};
use serde::Serialize;
use std::sync::{Arc, atomic::AtomicU32};
use stringnote_audio::{GuitarTone, Playback, TabClick};
use stringnote_score::TabPlaybackStep;
use tauri::State;

pub(super) struct TabPreview {
    pub(super) playback: Playback,
    pub(super) timeline: Vec<TabCue>,
    pub(super) follow_columns: bool,
    pub(super) count_in_beats: Option<u8>,
    pub(super) editor_loop: Option<(String, Arc<Vec<TabPlaybackStep>>)>,
    pub(super) click: Option<Arc<TabClick>>,
    pub(super) count_in_gain: Option<Arc<AtomicU32>>,
}

pub(super) struct TabCue {
    pub(super) start: f64,
    pub(super) end: f64,
    pub(super) bar: usize,
    pub(super) columns: (f64, f64),
}

#[derive(Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum TabPreviewStatus {
    CountIn { beat: u8, total: u8 },
    Playing { bar: usize, column: usize, revision: u32 },
    Finished,
}

pub struct TabPreviewRequest {
    pub steps: Vec<TabPlaybackStep>,
    pub bpm: f64,
    pub tone: GuitarTone,
    pub looping: bool,
    pub count_in: Option<(u8, u8)>,
    pub follow_columns: bool,
    pub editor_session: Option<String>,
    pub click: Option<(Vec<(u8, u8)>, f32)>,
}

impl BackingState {
    pub fn start_tab_preview(
        &self,
        request: TabPreviewRequest,
        generation: u32,
    ) -> Result<(), String> {
        let metro_volume = {
            let backing = self.0.lock().map_err(|error| error.to_string())?;
            backing.tab_generation.check(generation)?;
            backing.metro_prefs.volume
        };
        let TabPreviewRequest {
            steps,
            bpm,
            tone,
            looping,
            count_in,
            follow_columns,
            editor_session,
            click,
        } = request;
        let mut elapsed = 0.0;
        let timeline = steps
            .iter()
            .map(|step| {
                let start = elapsed;
                elapsed += step.quarter_beats * 60.0 / bpm;
                TabCue {
                    start,
                    end: elapsed,
                    bar: step.bar,
                    columns: step.columns,
                }
            })
            .collect();
        let editor_loop = editor_session
            .filter(|_| follow_columns && looping)
            .map(|session| (session, Arc::new(steps.clone())));
        let click = click.map(|(meters, click_gain)| {
            Arc::new(TabClick {
                meters,
                guitar_gain: Arc::clone(&self.3),
                click_gain: Arc::new(AtomicU32::new(click_gain.to_bits())),
            })
        });
        let prepared = Playback::prepare_tab_with_click(&steps, bpm, tone, click.as_deref())?;
        let count_in_gain = count_in
            .filter(|&(beats, unit)| (1..=16).contains(&beats) && matches!(unit, 1 | 2 | 4 | 8 | 16))
            .map(|_| {
                click
                    .as_ref()
                    .map(|c| Arc::clone(&c.click_gain))
                    .unwrap_or_else(|| Arc::new(AtomicU32::new(metro_volume.to_bits())))
            });
        let playback = Playback::create_prepared_tab_with_gains(
            &self.1,
            prepared,
            bpm,
            looping,
            count_in,
            count_in_gain.clone(),
            Some(Arc::clone(&self.3)),
            editor_loop.is_some(),
            true,
        )?;
        let mut backing = self.0.lock().map_err(|error| error.to_string())?;
        backing.tab_generation.check(generation)?;
        playback.set_paused(false);
        backing.tab_preview = Some(TabPreview {
            playback,
            timeline,
            follow_columns,
            click,
            count_in_gain,
            count_in_beats: count_in.map(|(beats, _)| beats).filter(|beats| *beats > 0),
            editor_loop,
        });
        Ok(())
    }
}

#[tauri::command]
pub fn begin_tab_preview(state: State<'_, BackingState>, score_id: &str) -> Result<u32, String> {
    let mut backing = state.0.lock().map_err(|error| error.to_string())?;
    backing.ensure_score(score_id)?;
    Ok(backing.tab_generation.advance())
}

#[tauri::command]
pub fn stop_tab_preview(state: State<'_, BackingState>) -> Result<(), String> {
    state
        .0
        .lock()
        .map_err(|error| error.to_string())?
        .stop_tab_preview();
    Ok(())
}

#[tauri::command(async)]
pub fn update_tab_editor_loop(
    state: State<'_, BackingState>,
    session: String,
    revision: u32,
    bpm: f64,
    tone: String,
) -> Result<(), String> {
    let tone = guitar_tone(&tone)?;
    let (steps, click) = {
        let backing = state.0.lock().map_err(|error| error.to_string())?;
        let Some(preview) = backing.tab_preview.as_ref() else {
            return Ok(());
        };
        let Some((current, steps)) = &preview.editor_loop else {
            return Ok(());
        };
        if *current != session || !preview.playback.request_tab_loop(revision) {
            return Ok(());
        }
        (Arc::clone(steps), preview.click.clone())
    };
    let prepared = Playback::prepare_tab_with_click(&steps, bpm, tone, click.as_deref())?;
    let backing = state.0.lock().map_err(|error| error.to_string())?;
    if let Some(preview) = backing.tab_preview.as_ref()
        && preview
            .editor_loop
            .as_ref()
            .is_some_and(|(current, _)| *current == session)
    {
        preview.playback.queue_tab_loop(revision, prepared);
    }
    Ok(())
}

#[tauri::command]
pub fn tab_preview_status(state: State<'_, BackingState>) -> Result<TabPreviewStatus, String> {
    let mut backing = state.0.lock().map_err(|error| error.to_string())?;
    let Some(preview) = backing
        .tab_preview
        .as_ref()
        .filter(|preview| !preview.playback.finished())
    else {
        backing.tab_preview = None;
        return Ok(TabPreviewStatus::Finished);
    };
    let Some((position, revision)) = preview.playback.tab_preview_cursor() else {
        let total = preview.count_in_beats.unwrap_or(1);
        let progress = preview.playback.tab_count_in_progress().unwrap_or(1.0);
        let beat = ((progress * f64::from(total)).floor() as u8)
            .saturating_add(1)
            .min(total);
        return Ok(TabPreviewStatus::CountIn { beat, total });
    };
    let index = preview.timeline.partition_point(|cue| cue.end <= position);
    let cue = preview
        .timeline
        .get(index)
        .or_else(|| preview.timeline.last())
        .ok_or("六线谱试听时间线为空。")?;
    let column = if preview.follow_columns && cue.end > cue.start {
        let progress = ((position - cue.start) / (cue.end - cue.start)).clamp(0.0, 1.0);
        (cue.columns.0 + (cue.columns.1 - cue.columns.0) * progress)
            .floor()
            .min(cue.columns.1.ceil() - 1.0)
            .max(cue.columns.0.floor())
    } else {
        cue.columns.0.floor()
    };
    Ok(TabPreviewStatus::Playing {
        bar: cue.bar,
        column: column as usize,
        revision,
    })
}
