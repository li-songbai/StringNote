use super::{BackingState, metronome::MetronomeStatus, validate_tone_key};
use serde::Serialize;
use std::sync::{
    Arc, Condvar, Mutex,
    atomic::AtomicU32,
};
use stringnote_audio::{
    Playback, PreparedTrack, TabClick, custom_soundfont_version, studio_tone,
};
use stringnote_score::TabPlaybackStep;
use tauri::State;

const MAX_CACHED_TAB_PREVIEWS: usize = 3;
const MAX_CACHED_TAB_BYTES: usize = 96 * 1024 * 1024;

#[derive(Clone, PartialEq, Eq)]
pub struct TabPreviewCacheKey {
    pub score_id: String,
    pub revision: i64,
    pub section: usize,
    pub loop_bars: Option<[usize; 2]>,
    pub from_editor: bool,
    pub bpm_bits: u64,
    pub tone: String,
    pub studio_tone: bool,
    pub soundfont_version: u64,
}

impl TabPreviewCacheKey {
    pub fn new(
        score_id: String,
        revision: i64,
        section: usize,
        loop_bars: Option<[usize; 2]>,
        from_editor: bool,
        bpm: f64,
        tone: impl Into<String>,
    ) -> Self {
        Self {
            score_id,
            revision,
            section,
            loop_bars,
            from_editor,
            bpm_bits: bpm.to_bits(),
            tone: tone.into(),
            studio_tone: studio_tone(),
            soundfont_version: custom_soundfont_version(),
        }
    }
}

struct CachedTabPreview {
    key: TabPreviewCacheKey,
    track: Arc<PreparedTrack>,
}

struct PendingRender {
    done: Mutex<Option<Result<Arc<PreparedTrack>, String>>>,
    ready: Condvar,
}

impl PendingRender {
    fn new() -> Self {
        Self {
            done: Mutex::new(None),
            ready: Condvar::new(),
        }
    }

    fn wait(&self) -> Result<Arc<PreparedTrack>, String> {
        let mut guard = self.done.lock().unwrap_or_else(|e| e.into_inner());
        while guard.is_none() {
            guard = self.ready.wait(guard).unwrap_or_else(|e| e.into_inner());
        }
        guard
            .clone()
            .unwrap_or_else(|| Err("六线谱音频合成状态异常。".into()))
    }

    fn finish(&self, result: Result<Arc<PreparedTrack>, String>) {
        let mut guard = self.done.lock().unwrap_or_else(|e| e.into_inner());
        *guard = Some(result);
        self.ready.notify_all();
    }
}

#[derive(Default)]
struct CacheInner {
    epoch: u64,
    entries: Vec<CachedTabPreview>,
    inflight: Vec<(TabPreviewCacheKey, Arc<PendingRender>)>,
}

#[derive(Default)]
pub(super) struct TabPreviewCache(Mutex<CacheInner>);

enum Lookup {
    Hit(Arc<PreparedTrack>),
    InFlight(Arc<PendingRender>),
    Render(Arc<PendingRender>, u64),
}

impl TabPreviewCache {
    pub(super) fn clear(&self) {
        let mut inner = self.0.lock().unwrap_or_else(|e| e.into_inner());
        inner.epoch = inner.epoch.wrapping_add(1);
        inner.entries.clear();
    }

    #[cfg(test)]
    pub(super) fn stats(&self) -> (usize, usize) {
        let inner = self.0.lock().unwrap_or_else(|e| e.into_inner());
        let bytes = inner.entries.iter().map(|entry| entry.track.byte_len()).sum();
        (inner.entries.len(), bytes)
    }

    pub(super) fn get_or_render(
        &self,
        key: TabPreviewCacheKey,
        render: impl FnOnce() -> Result<PreparedTrack, String>,
    ) -> Result<Arc<PreparedTrack>, String> {
        let action = {
            let mut inner = self.0.lock().unwrap_or_else(|e| e.into_inner());
            if let Some(idx) = inner.entries.iter().position(|entry| entry.key == key) {
                let entry = inner.entries.remove(idx);
                let track = Arc::clone(&entry.track);
                inner.entries.push(entry);
                Lookup::Hit(track)
            } else if let Some((_, pending)) =
                inner.inflight.iter().find(|(inflight_key, _)| *inflight_key == key)
            {
                Lookup::InFlight(Arc::clone(pending))
            } else {
                let pending = Arc::new(PendingRender::new());
                inner.inflight.push((key.clone(), Arc::clone(&pending)));
                Lookup::Render(pending, inner.epoch)
            }
        };
        match action {
            Lookup::Hit(track) => Ok(track),
            Lookup::InFlight(pending) => pending.wait(),
            Lookup::Render(pending, render_epoch) => {
                let result = render().map(Arc::new);
                {
                    let mut inner = self.0.lock().unwrap_or_else(|e| e.into_inner());
                    inner.inflight.retain(|(inflight_key, item)| {
                        !(Arc::ptr_eq(item, &pending) && *inflight_key == key)
                    });
                    // Only commit into the cache if no `clear()` invalidated this epoch while rendering.
                    if inner.epoch == render_epoch
                        && let Ok(track) = &result
                    {
                        inner.entries.retain(|entry| entry.key != key);
                        inner.entries.push(CachedTabPreview {
                            key,
                            track: Arc::clone(track),
                        });
                        evict_excess(&mut inner.entries);
                    }
                }
                pending.finish(result.clone());
                result
            }
        }
    }
}

fn evict_excess(entries: &mut Vec<CachedTabPreview>) {
    while entries.len() > MAX_CACHED_TAB_PREVIEWS {
        entries.remove(0);
    }
    while entries.len() > 1 {
        let total: usize = entries.iter().map(|entry| entry.track.byte_len()).sum();
        if total <= MAX_CACHED_TAB_BYTES {
            break;
        }
        entries.remove(0);
    }
}

pub(super) struct TabPreview {
    generation: u32,
    pub(super) playback: Playback,
    pub(super) prepared: Arc<PreparedTrack>,
    pub(super) steps: Arc<Vec<TabPlaybackStep>>,
    pub(super) bpm: f64,
    pub(super) looping: bool,
    pub(super) paused: bool,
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
    CountIn { beat: u8, total: u8, paused: bool },
    Playing { bar: usize, column: usize, revision: u32 },
    Paused { bar: usize, column: usize, revision: u32 },
    Finished,
}

pub struct TabPreviewRequest {
    pub cache_key: Option<TabPreviewCacheKey>,
    pub steps: Vec<TabPlaybackStep>,
    pub bpm: f64,
    pub tone: String,
    pub looping: bool,
    pub count_in: Option<(u8, u8)>,
    pub follow_columns: bool,
    pub editor_session: Option<String>,
    pub click: Option<(Vec<(u8, u8)>, f32)>,
    pub start_bar: Option<usize>,
}

fn build_timeline(steps: &[TabPlaybackStep], bpm: f64) -> Vec<TabCue> {
    let mut elapsed = 0.0;
    steps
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
        .collect()
}

fn preview_status_of(preview: &TabPreview) -> Result<TabPreviewStatus, String> {
    let Some((position, revision)) = preview.playback.tab_preview_cursor() else {
        let total = preview.count_in_beats.unwrap_or(1);
        let progress = preview.playback.tab_count_in_progress().unwrap_or(1.0);
        let beat = ((progress * f64::from(total)).floor() as u8)
            .saturating_add(1)
            .min(total);
        return Ok(TabPreviewStatus::CountIn {
            beat,
            total,
            paused: preview.paused,
        });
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
    if preview.paused {
        Ok(TabPreviewStatus::Paused {
            bar: cue.bar,
            column: column as usize,
            revision,
        })
    } else {
        Ok(TabPreviewStatus::Playing {
            bar: cue.bar,
            column: column as usize,
            revision,
        })
    }
}

fn find_cue_start(timeline: &[TabCue], bar: usize, column: Option<usize>) -> Option<f64> {
    if let Some(col) = column {
        let col = col as f64;
        if let Some(cue) = timeline
            .iter()
            .find(|cue| cue.bar == bar && cue.columns.0 <= col && col < cue.columns.1)
        {
            return Some(cue.start);
        }
    }
    timeline.iter().find(|cue| cue.bar == bar).map(|cue| cue.start)
}

impl BackingState {
    pub fn prewarm_tab_preview(
        &self,
        score_id: &str,
        cache_key: TabPreviewCacheKey,
        steps: Vec<TabPlaybackStep>,
        bpm: f64,
        tone: &str,
    ) -> Result<(), String> {
        let cache = {
            let backing = self.0.lock().map_err(|error| error.to_string())?;
            if backing.score_id.as_deref() != Some(score_id) {
                return Ok(());
            }
            Arc::clone(&backing.tab_preview_cache)
        };
        let _ = cache.get_or_render(cache_key, || Playback::prepare_tab_for_key(steps, bpm, tone))?;
        Ok(())
    }

    pub fn start_tab_preview(
        &self,
        request: TabPreviewRequest,
        generation: u32,
    ) -> Result<Option<MetronomeStatus>, String> {
        let (metro_volume, cache) = {
            let backing = self.0.lock().map_err(|error| error.to_string())?;
            backing.tab_generation.check(generation)?;
            (backing.metro_prefs.volume, Arc::clone(&backing.tab_preview_cache))
        };
        let TabPreviewRequest {
            cache_key,
            steps,
            bpm,
            tone,
            looping,
            count_in,
            follow_columns,
            editor_session,
            click,
            start_bar,
        } = request;
        let timeline = build_timeline(&steps, bpm);
        let initial_seconds = start_bar
            .filter(|_| !looping)
            .and_then(|bar| find_cue_start(&timeline, bar, None))
            .filter(|seconds| *seconds > 0.0);
        let steps_arc = Arc::new(steps);
        let editor_loop = editor_session
            .filter(|_| follow_columns && looping)
            .map(|session| (session, Arc::clone(&steps_arc)));
        let click = click.map(|(meters, click_gain)| {
            Arc::new(TabClick {
                meters,
                guitar_gain: Arc::clone(&self.3),
                click_gain: Arc::new(AtomicU32::new(click_gain.to_bits())),
            })
        });
        let base_track = match cache_key {
            Some(key) => cache.get_or_render(key, || {
                Playback::prepare_tab_for_key(steps_arc.iter().cloned(), bpm, &tone)
            })?,
            None => Arc::new(Playback::prepare_tab_for_key(steps_arc.iter().cloned(), bpm, &tone)?),
        };
        let mut prepared = base_track.share_audio_only();
        if let Some(click) = click.as_deref() {
            Playback::attach_tab_click(&mut prepared, &steps_arc, bpm, click)?;
        }
        let effective_count_in = count_in.filter(|_| initial_seconds.is_none());
        let count_in_gain = effective_count_in
            .filter(|&(beats, unit)| (1..=16).contains(&beats) && matches!(unit, 1 | 2 | 4 | 8 | 16))
            .map(|_| {
                click
                    .as_ref()
                    .map(|c| Arc::clone(&c.click_gain))
                    .unwrap_or_else(|| Arc::new(AtomicU32::new(metro_volume.to_bits())))
            });
        let playback = Playback::create_prepared_tab_at(
            &self.1,
            prepared,
            bpm,
            looping,
            effective_count_in,
            count_in_gain.clone(),
            Some(Arc::clone(&self.3)),
            editor_loop.is_some(),
            initial_seconds,
            true,
        )?;
        let preview = TabPreview {
            generation,
            playback,
            prepared: base_track,
            steps: steps_arc,
            bpm,
            looping,
            paused: false,
            timeline,
            follow_columns,
            click,
            count_in_gain,
            count_in_beats: effective_count_in
                .map(|(beats, _)| beats)
                .filter(|beats| *beats > 0),
            editor_loop,
        };
        let stopped_metro = {
            let mut backing = self.0.lock().map_err(|error| error.to_string())?;
            backing.commit_tab_preview(generation, preview)?
        };
        self.clear_audition()?;
        Ok(stopped_metro)
    }
    fn stop_preview_request(&self, generation: Option<u32>) -> Result<(), String> {
        let mut backing = self.0.lock().map_err(|error| error.to_string())?;
        if let Some(expected) = generation {
            if backing.tab_preview.as_ref().map(|p| p.generation) != Some(expected) {
                return Ok(());
            }
            // A newer start may still be rendering. Drop only the old output.
            if backing.tab_generation.check(expected).is_err() {
                backing.tab_preview = None;
                return Ok(());
            }
        }
        backing.stop_tab_preview();
        Ok(())
    }

    pub fn set_tab_preview_paused(&self, paused: bool, generation: Option<u32>) -> Result<TabPreviewStatus, String> {
        let mut backing = self.0.lock().map_err(|error| error.to_string())?;
        if generation.is_some_and(|id| backing.tab_preview.as_ref().map(|p| p.generation) != Some(id)) {
            return Ok(TabPreviewStatus::Finished);
        }
        let Some(preview) = backing
            .tab_preview
            .as_mut()
            .filter(|preview| !preview.playback.finished())
        else {
            backing.tab_preview = None;
            return Ok(TabPreviewStatus::Finished);
        };
        preview.playback.set_paused(paused);
        preview.paused = paused;
        preview_status_of(preview)
    }

    pub fn seek_tab_preview(
        &self,
        bar: usize,
        column: Option<usize>,
        expected: Option<u32>,
    ) -> Result<TabPreviewStatus, String> {
        let (generation, prepared_base, steps, bpm, click, target_seconds) = {
            let backing = self.0.lock().map_err(|error| error.to_string())?;
            let Some(preview) = backing
                .tab_preview
                .as_ref()
                .filter(|preview| !preview.playback.finished())
            else {
                return Ok(TabPreviewStatus::Finished);
            };
            if expected.is_some_and(|id| id != preview.generation)
                || backing.tab_generation.check(preview.generation).is_err()
            {
                return Ok(TabPreviewStatus::Finished);
            }
            if preview.looping {
                return Err("循环试听模式不支持直接跳转。".into());
            }
            let target_seconds = find_cue_start(&preview.timeline, bar, column)
                .ok_or("找不到目标小节对应的试听位置。")?;
            (
                preview.generation,
                Arc::clone(&preview.prepared),
                Arc::clone(&preview.steps),
                preview.bpm,
                preview.click.clone(),
                target_seconds,
            )
        };
        let mut prepared = prepared_base.share_audio_only();
        if let Some(click) = click.as_deref() {
            Playback::attach_tab_click(&mut prepared, &steps, bpm, click)?;
        }
        let playback = Playback::create_prepared_tab_at(
            &self.1,
            prepared,
            bpm,
            false,
            None,
            None,
            Some(Arc::clone(&self.3)),
            false,
            (target_seconds > 0.0).then_some(target_seconds),
            true,
        )?;
        let mut backing = self.0.lock().map_err(|error| error.to_string())?;
        if backing.tab_generation.check(generation).is_err() {
            return Ok(TabPreviewStatus::Finished);
        }
        let Some(preview) = backing.tab_preview.as_mut() else {
            return Ok(TabPreviewStatus::Finished);
        };
        if !preview.paused {
            playback.set_paused(false);
        }
        preview.playback = playback;
        preview.count_in_beats = None;
        preview.count_in_gain = None;
        preview_status_of(preview)
    }
}

#[tauri::command]
pub fn begin_tab_preview(state: State<'_, BackingState>, score_id: &str) -> Result<u32, String> {
    let mut backing = state.0.lock().map_err(|error| error.to_string())?;
    backing.ensure_score(score_id)?;
    Ok(backing.tab_generation.advance())
}

#[tauri::command]
pub fn stop_tab_preview(state: State<'_, BackingState>, generation: Option<u32>) -> Result<(), String> {
    state.stop_preview_request(generation)
}

#[tauri::command]
pub fn set_tab_preview_paused(
    state: State<'_, BackingState>,
    paused: bool,
    generation: Option<u32>,
) -> Result<TabPreviewStatus, String> {
    state.set_tab_preview_paused(paused, generation)
}

#[tauri::command(async)]
pub fn seek_tab_preview(
    state: State<'_, BackingState>,
    generation: Option<u32>,
    bar: usize,
    column: Option<usize>,
) -> Result<TabPreviewStatus, String> {
    state.seek_tab_preview(bar, column, generation)
}

#[tauri::command(async)]
pub fn update_tab_editor_loop(
    state: State<'_, BackingState>,
    session: String,
    revision: u32,
    bpm: f64,
    tone: String,
) -> Result<(), String> {
    let tone = validate_tone_key(&tone)?;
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
    let prepared = Playback::prepare_tab_with_click_for_key(&steps, bpm, &tone, click.as_deref())?;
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
pub fn tab_preview_status(state: State<'_, BackingState>, generation: Option<u32>) -> Result<TabPreviewStatus, String> {
    let mut backing = state.0.lock().map_err(|error| error.to_string())?;
    if generation.is_some_and(|id| backing.tab_preview.as_ref().map(|p| p.generation) != Some(id)) {
        return Ok(TabPreviewStatus::Finished);
    }
    let Some(preview) = backing
        .tab_preview
        .as_ref()
        .filter(|preview| !preview.playback.finished())
    else {
        backing.tab_preview = None;
        return Ok(TabPreviewStatus::Finished);
    };
    preview_status_of(preview)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicUsize, Ordering};
    use stringnote_audio::AudioOutput;
    use stringnote_score::{Score, decode_json};

    fn sample_two_bar_steps() -> Vec<TabPlaybackStep> {
        let score: Score = decode_json(
            br#"{"TabSections":[{"ColumnsPerBar":4,"Bars":[
                {"Notes":[{"Column":0,"StringIndex":0,"Fret":"0"}],"ColumnMetas":[{"Column":0,"Duration":"Whole"}]},
                {"Notes":[{"Column":0,"StringIndex":1,"Fret":"3"}],"ColumnMetas":[{"Column":0,"Duration":"Whole"}]}
            ]}]}"#,
        )
        .unwrap();
        score.tab_editor_preview(0, None).unwrap()
    }

    #[test]
    fn tab_preview_cache_reuses_and_deduplicates_concurrent_renders() {
        let cache = Arc::new(TabPreviewCache::default());
        let steps = sample_two_bar_steps();
        let key = TabPreviewCacheKey::new("s1".into(), 1, 0, None, false, 120.0, "steel");
        let renders = Arc::new(AtomicUsize::new(0));

        let (t1, t2) = std::thread::scope(|scope| {
            let h1 = scope.spawn({
                let cache = Arc::clone(&cache);
                let key = key.clone();
                let steps = steps.clone();
                let renders = Arc::clone(&renders);
                move || {
                    cache
                        .get_or_render(key, || {
                            renders.fetch_add(1, Ordering::SeqCst);
                            std::thread::sleep(std::time::Duration::from_millis(40));
                            Playback::prepare_tab_for_key(steps, 120.0, "steel")
                        })
                        .unwrap()
                }
            });
            std::thread::sleep(std::time::Duration::from_millis(10));
            let h2 = scope.spawn({
                let cache = Arc::clone(&cache);
                let key = key.clone();
                let steps = steps.clone();
                let renders = Arc::clone(&renders);
                move || {
                    cache
                        .get_or_render(key, || {
                            renders.fetch_add(1, Ordering::SeqCst);
                            Playback::prepare_tab_for_key(steps, 120.0, "steel")
                        })
                        .unwrap()
                }
            });
            (h1.join().unwrap(), h2.join().unwrap())
        });

        assert_eq!(renders.load(Ordering::SeqCst), 1);
        assert!(Arc::ptr_eq(&t1, &t2));

        let t3 = cache
            .get_or_render(key, || {
                renders.fetch_add(1, Ordering::SeqCst);
                Playback::prepare_tab_for_key(steps, 120.0, "steel")
            })
            .unwrap();
        assert_eq!(renders.load(Ordering::SeqCst), 1);
        assert!(Arc::ptr_eq(&t1, &t3));
    }

    #[test]
    fn tab_preview_pause_and_seek_preserve_position_without_rerendering() {
        let (output, _rx) = AudioOutput::in_memory();
        let state = BackingState(
            Mutex::default(),
            output,
            Mutex::default(),
            Arc::new(AtomicU32::new(0.8_f32.to_bits())),
        );
        state.replace(Some("s1".into()), None, None).unwrap();
        let steps = sample_two_bar_steps();
        let key = TabPreviewCacheKey::new("s1".into(), 1, 0, None, false, 120.0, "steel");
        state
            .prewarm_tab_preview("s1", key.clone(), steps.clone(), 120.0, "steel")
            .unwrap();

        let generation = state.0.lock().unwrap().tab_generation.advance();
        state
            .start_tab_preview(
                TabPreviewRequest {
                    cache_key: Some(key),
                    steps,
                    bpm: 120.0,
                    tone: "steel".into(),
                    looping: false,
                    count_in: None,
                    follow_columns: false,
                    editor_session: None,
                    click: Some((vec![(4, 4), (4, 4)], 0.7)),
                    start_bar: None,
                },
                generation,
            )
            .unwrap();

        let stale = Some(generation.wrapping_sub(1));
        state.stop_preview_request(stale).unwrap();
        assert!(matches!(state.set_tab_preview_paused(true, stale).unwrap(), TabPreviewStatus::Finished));
        assert!(matches!(state.seek_tab_preview(1, None, stale).unwrap(), TabPreviewStatus::Finished));
        assert!(!state.0.lock().unwrap().tab_preview.as_ref().unwrap().paused);

        match state.set_tab_preview_paused(true, Some(generation)).unwrap() {
            TabPreviewStatus::Paused { bar, .. } => assert_eq!(bar, 0),
            _ => panic!("expected Paused status at bar 0"),
        }

        // Seeking while paused moves directly to bar 1 and stays paused without deadlocking.
        match state.seek_tab_preview(1, None, Some(generation)).unwrap() {
            TabPreviewStatus::Paused { bar, .. } => assert_eq!(bar, 1),
            _ => panic!("expected Paused status at bar 1 after seek"),
        }

        // Resuming reports Playing at bar 1.
        match state.set_tab_preview_paused(false, Some(generation)).unwrap() {
            TabPreviewStatus::Playing { bar, .. } => assert_eq!(bar, 1),
            _ => panic!("expected Playing status at bar 1 after resume"),
        }

        let pending = state.0.lock().unwrap().tab_generation.advance();
        state.stop_preview_request(Some(generation)).unwrap();
        let guard = state.0.lock().unwrap();
        assert!(guard.tab_preview.is_none());
        assert!(guard.tab_generation.check(pending).is_ok());
    }
}
