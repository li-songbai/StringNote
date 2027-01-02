use super::{BackingState, validate_tone_key};
use serde::{Deserialize, Serialize};
use std::sync::{
    Arc, Mutex, OnceLock,
    atomic::{AtomicBool, AtomicU32, Ordering},
};
use stringnote_audio::{
    BackingGuideInput, BackingSync, GuitarTone, PreparedTrack, SharedGuideSlot,
    custom_soundfont_version, render_backing_guide_window_for_key, studio_tone,
};
use stringnote_library::Library;
use stringnote_score::TabPlaybackStep;
use tauri::State;

const MAX_CACHED_GUIDES: usize = 2;
const MAX_CACHED_GUIDE_BYTES: usize = 64 * 1024 * 1024;

#[derive(Clone, PartialEq, Eq)]
pub(super) struct GuideCacheKey {
    pub(super) score_id: String,
    pub(super) revision: i64,
    pub(super) section: Option<usize>,
    pub(super) bpm: i32,
    pub(super) speed_bits: u32,
    pub(super) tone: String,
    pub(super) studio_tone: bool,
    pub(super) soundfont_version: u64,
}

pub(super) struct CachedGuide {
    pub(super) key: GuideCacheKey,
    pub(super) track: Option<Arc<PreparedTrack>>,
}

pub(super) struct PendingLazyGuide {
    pub(super) key: GuideCacheKey,
    pub(super) steps: Vec<TabPlaybackStep>,
    pub(super) bpm: i32,
    pub(super) offset: f64,
    pub(super) speed: f32,
    pub(super) range: (f64, f64),
    pub(super) tone: String,
    pub(super) slot: SharedGuideSlot,
    pub(super) spawned: bool,
    pub(super) cancelled: Arc<AtomicBool>,
}

impl Drop for PendingLazyGuide {
    fn drop(&mut self) {
        self.cancelled.store(true, Ordering::Release);
    }
}

pub(super) fn lookup_cached_guide(
    cache: &Mutex<Vec<CachedGuide>>,
    key: &GuideCacheKey,
    req_start: f64,
    req_end: f64,
) -> Option<Option<Arc<PreparedTrack>>> {
    let mut entries = cache.lock().ok()?;
    let idx = entries.iter().position(|entry| {
        entry.key == *key
            && match &entry.track {
                Some(track) => track.covers_window(req_start, req_end),
                None => true,
            }
    })?;
    let entry = entries.remove(idx);
    let result = entry.track.clone();
    entries.push(entry);
    Some(result)
}

pub(super) fn store_cached_guide(
    cache: &Mutex<Vec<CachedGuide>>,
    key: GuideCacheKey,
    track: Option<Arc<PreparedTrack>>,
) {
    let Ok(mut entries) = cache.lock() else {
        return;
    };
    entries.retain(|entry| entry.key != key);
    entries.push(CachedGuide { key, track });
    while entries.len() > MAX_CACHED_GUIDES {
        entries.remove(0);
    }
    while entries.len() > 1 {
        let total: usize = entries
            .iter()
            .filter_map(|entry| entry.track.as_ref())
            .map(|track| track.byte_len())
            .sum();
        if total <= MAX_CACHED_GUIDE_BYTES {
            break;
        }
        entries.remove(0);
    }
}

impl BackingState {
    pub(super) fn trigger_pending_guide_if_needed(&self) {
        let job = {
            let Ok(mut backing) = self.0.lock() else {
                return;
            };
            let cache = Arc::clone(&backing.guide_cache);
            let Some(pending) = backing.pending_guide.as_mut() else {
                return;
            };
            if pending.spawned || pending.slot.get().is_some() {
                return;
            }
            pending.spawned = true;
            (
                cache,
                pending.key.clone(),
                pending.steps.clone(),
                pending.bpm,
                pending.offset,
                pending.speed,
                pending.range,
                pending.tone.clone(),
                Arc::clone(&pending.slot),
                Arc::clone(&pending.cancelled),
            )
        };
        let (cache, key, steps, bpm, offset, speed, range, tone, slot, cancelled) = job;
        let _ = std::thread::Builder::new()
            .name("stringnote-guide-lazy".into())
            .spawn(move || {
                if cancelled.load(Ordering::Acquire) {
                    return;
                }
                if let Ok(rendered) =
                    render_backing_guide_window_for_key(steps, bpm, offset, speed, range, &tone)
                {
                    if cancelled.load(Ordering::Acquire) {
                        return;
                    }
                    if let Some(track) = &rendered {
                        let _ = slot.set(Arc::clone(track));
                    }
                    store_cached_guide(&cache, key, rendered);
                }
            });
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SyncRequest {
    pub(crate) bpm: i32,
    pub(crate) offset: f64,
    pub(crate) click: Option<(u8, f32)>,
    pub(crate) guide: Option<GuideRequest>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct GuideRequest {
    pub(crate) score_id: String,
    pub(crate) revision: i64,
    pub(crate) section: Option<usize>,
    pub(crate) tone: String,
}

#[derive(Serialize)]
pub(crate) struct GuideVisit {
    pub(crate) section: usize,
    pub(crate) bar: usize,
    pub(crate) start: f64,
    pub(crate) end: f64,
    pub(crate) columns: Vec<(f64, f64, f64, f64)>,
}

fn guide_timeline(
    bpm: i32,
    offset: f64,
    sections: &[(usize, Vec<stringnote_score::TabPlaybackStep>)],
) -> (Vec<GuideVisit>, Option<f64>) {
    let mut visits: Vec<GuideVisit> = Vec::new();
    let seconds_per_beat = 60.0 / f64::from(bpm);
    let mut elapsed = 0.0;
    let mut first_note = None;
    for (section, steps) in sections {
        let mut previous = None;
        for step in steps {
            if !step.is_rest
                && (!step.notes.is_empty() || step.strike == stringnote_score::TabStrike::Slap)
            {
                first_note.get_or_insert(elapsed);
            }
            let start = elapsed + offset;
            elapsed += step.quarter_beats * seconds_per_beat;
            let end = elapsed + offset;
            let column = (start, end, step.columns.0, step.columns.1);
            if previous == Some(step.visit) {
                let visit = visits.last_mut().unwrap();
                visit.end = end;
                visit.columns.push(column);
            } else {
                visits.push(GuideVisit {
                    section: *section,
                    bar: step.bar,
                    start,
                    end,
                    columns: vec![column],
                });
                previous = Some(step.visit);
            }
        }
    }
    (visits, first_note)
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BackingGuidePreview {
    pub(crate) guide_visits: Vec<GuideVisit>,
    pub(crate) guide_first_note: Option<f64>,
}

#[tauri::command(async)]
pub fn preview_backing_guide(
    library: State<'_, Mutex<Library>>,
    score_id: &str,
    revision: i64,
    section: Option<usize>,
    bpm: i32,
    offset: f64,
) -> Result<BackingGuidePreview, String> {
    let prepared = SyncRequest {
        bpm,
        offset,
        click: None,
        guide: Some(GuideRequest {
            score_id: score_id.into(),
            revision,
            section,
            tone: "steel".into(),
        }),
    }
    .prepare(&library, Arc::default(), None)?;
    Ok(BackingGuidePreview {
        guide_visits: prepared.visits,
        guide_first_note: prepared.first_note,
    })
}

pub(super) struct GuideResolveContext<'a> {
    pub(super) speed: f32,
    pub(super) range: (f64, f64),
    pub(super) cache: &'a Mutex<Vec<CachedGuide>>,
}

pub(super) struct PreparedSync {
    pub(super) sync: BackingSync,
    pub(super) visits: Vec<GuideVisit>,
    pub(super) first_note: Option<f64>,
    pub(super) pending_lazy: Option<PendingLazyGuide>,
}

impl SyncRequest {
    pub(super) fn prepare(
        self,
        library: &Mutex<Library>,
        guitar_gain: Arc<AtomicU32>,
        resolve: Option<GuideResolveContext<'_>>,
    ) -> Result<PreparedSync, String> {
        if !(24..=240).contains(&self.bpm) || !(-600.0..=36_000.0).contains(&self.offset) {
            return Err("同步需要有效的基准 BPM 和同步偏移。".into());
        }
        let mut visits = Vec::new();
        let mut first_note = None;
        let mut pending_lazy = None;
        let guide = if let Some(guide) = self.guide {
            let tone = validate_tone_key(&guide.tone)?;
            let score = crate::commands::load_decoded_score(library, &guide.score_id, guide.revision)?;
            let sections = score.tab_practice_sections(guide.section)?;
            (visits, first_note) = guide_timeline(self.bpm, self.offset, &sections);
            let steps: Vec<TabPlaybackStep> =
                sections.into_iter().flat_map(|(_, steps)| steps).collect();
            if let Some(ctx) = resolve {
                let speed_f64 = f64::from(ctx.speed);
                let req_start = (ctx.range.0 - self.offset) / speed_f64;
                let req_end = (ctx.range.1 - self.offset) / speed_f64;
                let key = GuideCacheKey {
                    score_id: guide.score_id,
                    revision: guide.revision,
                    section: guide.section,
                    bpm: self.bpm,
                    speed_bits: ctx.speed.to_bits(),
                    tone: tone.clone(),
                    studio_tone: studio_tone(),
                    soundfont_version: custom_soundfont_version(),
                };
                if let Some(cached) = lookup_cached_guide(ctx.cache, &key, req_start, req_end) {
                    cached.map(|track| {
                        let slot = Arc::new(OnceLock::new());
                        let _ = slot.set(track);
                        BackingGuideInput::Prepared(slot, guitar_gain)
                    })
                } else {
                    let gain_now = f32::from_bits(guitar_gain.load(Ordering::Relaxed));
                    let has_playable = steps.iter().any(|step| {
                        !step.notes.is_empty() || step.strike != stringnote_score::TabStrike::None
                    });
                    if !has_playable {
                        store_cached_guide(ctx.cache, key, None);
                        None
                    } else if req_end <= 0.0 {
                        // Playable notes exist later in the score, just not in this pre-offset window.
                        // Do NOT poison `guide_cache` with a wildcard `None` that would silence later windows.
                        None
                    } else if gain_now == 0.0 {
                        let slot = Arc::new(OnceLock::new());
                        pending_lazy = Some(PendingLazyGuide {
                            key,
                            steps,
                            bpm: self.bpm,
                            offset: self.offset,
                            speed: ctx.speed,
                            range: ctx.range,
                            tone,
                            slot: Arc::clone(&slot),
                            spawned: false,
                            cancelled: Arc::new(AtomicBool::new(false)),
                        });
                        Some(BackingGuideInput::Prepared(slot, guitar_gain))
                    } else {
                        let rendered = render_backing_guide_window_for_key(
                            steps,
                            self.bpm,
                            self.offset,
                            ctx.speed,
                            ctx.range,
                            &tone,
                        )?;
                        store_cached_guide(ctx.cache, key, rendered.clone());
                        rendered.map(|track| {
                            let slot = Arc::new(OnceLock::new());
                            let _ = slot.set(track);
                            BackingGuideInput::Prepared(slot, guitar_gain)
                        })
                    }
                }
            } else {
                let fallback_tone = crate::backing::guitar_tone(&tone).unwrap_or(GuitarTone::Steel);
                Some(BackingGuideInput::Steps(steps, fallback_tone, guitar_gain))
            }
        } else {
            None
        };
        Ok(PreparedSync {
            sync: BackingSync {
                bpm: self.bpm,
                offset: self.offset,
                click: self.click,
                guide,
            },
            visits,
            first_note,
            pending_lazy,
        })
    }
}
