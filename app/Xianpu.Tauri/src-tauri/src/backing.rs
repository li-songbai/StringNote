use serde::{Deserialize, Serialize};
use std::{
    path::PathBuf,
    sync::{Arc, Mutex, OnceLock, atomic::{AtomicU32, Ordering}},
};
use stringnote_audio::{
    AudioOutput, BackingGuideInput, BackingSync, GuitarTone, Metronome, Playback, PreparedTrack,
    SharedGuideSlot, TabClick, Track, custom_soundfont_version, render_backing_guide_window,
    studio_tone,
};
use stringnote_library::Library;
use stringnote_score::{BackingMetadata, Score, TabPlaybackStep, decode_json};
use tauri::{AppHandle, Emitter, State};

pub struct BackingState(Mutex<Backing>, AudioOutput, Mutex<AuditionSlot>, Arc<AtomicU32>);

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
        if self.0 == generation { Ok(()) } else { Err(PLAYBACK_CANCELLED.into()) }
    }
}

#[cfg(target_os = "android")]
impl BackingState {
    pub(crate) fn backing_finished(&self) -> Option<bool> {
        self.0.lock().ok()?.playback.as_deref().map(Playback::finished)
    }

    pub(crate) fn pause_for_background(&self, app: &AppHandle, keep_backing: bool) -> Result<Option<f64>, String> {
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
        Self(Mutex::default(), AudioOutput::default(), Mutex::default(), Arc::new(AtomicU32::new(0.596_f32.to_bits())))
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

#[tauri::command]
pub fn set_score_audition_volume(state: State<'_, BackingState>, volume: f32) -> Result<(), String> {
    if !volume.is_finite() || !(0.0..=1.0).contains(&volume) {
        return Err("试听音量必须在 0 到 1 之间。".into());
    }
    state.3.store(volume.to_bits(), Ordering::Relaxed);
    if volume > 0.0 {
        state.trigger_pending_guide_if_needed();
    }
    Ok(())
}

#[tauri::command(async)]
pub fn audition_score_chord(
    state: State<'_, BackingState>,
    frets: [Option<u8>; 6],
    capo: Option<&str>,
    tone: Option<&str>,
) -> Result<(), String> {
    let step = stringnote_score::chord_audition_step(frets, capo.unwrap_or_default())?;
    state.audition_chords([step], 120, guitar_tone(tone.unwrap_or("steel"))?)
}

#[tauri::command(async)]
pub fn audition_theory_notes(
    state: State<'_, BackingState>,
    midis: Vec<u8>,
    interval_ms: u32,
    tone: Option<&str>,
) -> Result<(), String> {
    if midis.is_empty() || midis.len() > 64 {
        return Err("试听音符数量需在 1–64 之间。".into());
    }
    let guitar = guitar_tone(tone.unwrap_or("steel"))?;
    let make_note = |idx: usize, pitch: u8| stringnote_score::TabPlaybackNote {
        string: (idx % 6) as u8,
        pitch: pitch.clamp(24, 108),
        link_to_next: stringnote_score::TabPlaybackLink::None,
        pitch_effect: None,
        grace: None,
    };
    let steps = if interval_ms <= 60 {
        vec![stringnote_score::TabPlaybackStep {
            bar: 0,
            visit: 0,
            columns: (0.0, 1.0),
            quarter_beats: 2.4,
            notes: midis.into_iter().enumerate().map(|(i, p)| make_note(i, p)).collect(),
            strum_interval_ms: interval_ms.min(60) as u8,
            accent: false,
            palm_mute: false,
            let_ring: true,
            is_rest: false,
            strike: stringnote_score::TabStrike::None,
            dead_strings: 0,
        }]
    } else {
        let step_beats = (f64::from(interval_ms) / 500.0).clamp(0.14, 2.0);
        let total = midis.len();
        midis
            .into_iter()
            .enumerate()
            .map(|(i, pitch)| stringnote_score::TabPlaybackStep {
                bar: 0,
                visit: i,
                columns: (i as f64, (i + 1) as f64),
                quarter_beats: if i + 1 == total { step_beats.max(1.2) } else { step_beats },
                notes: vec![make_note(i, pitch)],
                strum_interval_ms: 0,
                accent: false,
                palm_mute: false,
                let_ring: true,
                is_rest: false,
                strike: stringnote_score::TabStrike::None,
                dead_strings: 0,
            })
            .collect()
    };
    state.audition_chords(steps, 120, guitar)
}

#[tauri::command]
pub fn stop_theory_audition(state: State<'_, BackingState>) -> Result<(), String> {
    state.2.lock().map_err(|error| error.to_string())?.clear();
    Ok(())
}

#[tauri::command(async)]
pub fn render_soundfont_notes(
    midis: Vec<u8>,
    tone: Option<&str>,
) -> Result<tauri::ipc::Response, String> {
    let guitar = guitar_tone(tone.unwrap_or("steel"))?;
    let bytes = stringnote_audio::render_guitar_note_samples(&midis, guitar)?;
    Ok(tauri::ipc::Response::new(bytes))
}

#[tauri::command(async)]
pub fn audition_score_progression(
    state: State<'_, BackingState>,
    frets: Vec<[Option<u8>; 6]>,
    capo: &str,
    tone: &str,
    bpm: i32,
) -> Result<(), String> {
    if frets.is_empty() || frets.len() > 64 {
        return Err("请选择含 1–64 个可试听和弦的歌词行。".into());
    }
    let bpm = bpm.clamp(30, 240);
    let seconds = (120.0 / f64::from(bpm)).clamp(0.65, 1.5);
    let steps = frets
        .into_iter()
        .map(|shape| {
            let mut step = stringnote_score::chord_audition_step(shape, capo)?;
            step.quarter_beats = seconds * f64::from(bpm) / 60.0;
            Ok(step)
        })
        .collect::<Result<Vec<_>, &'static str>>()?;
    state.audition_chords(steps, bpm, guitar_tone(tone)?)
}

const MAX_CACHED_GUIDES: usize = 2;

#[derive(Clone, PartialEq, Eq)]
struct GuideCacheKey {
    score_id: String,
    revision: i64,
    section: Option<usize>,
    bpm: i32,
    speed_bits: u32,
    tone: GuitarTone,
    studio_tone: bool,
    soundfont_version: u64,
}

struct CachedGuide {
    key: GuideCacheKey,
    track: Option<Arc<PreparedTrack>>,
}

struct PendingLazyGuide {
    key: GuideCacheKey,
    steps: Vec<TabPlaybackStep>,
    bpm: i32,
    offset: f64,
    speed: f32,
    range: (f64, f64),
    tone: GuitarTone,
    slot: SharedGuideSlot,
    spawned: bool,
}

fn lookup_cached_guide(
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

fn store_cached_guide(
    cache: &Mutex<Vec<CachedGuide>>,
    key: GuideCacheKey,
    track: Option<Arc<PreparedTrack>>,
) {
    let Ok(mut entries) = cache.lock() else { return; };
    entries.retain(|entry| entry.key != key);
    if entries.len() >= MAX_CACHED_GUIDES {
        entries.remove(0);
    }
    entries.push(CachedGuide { key, track });
}

#[derive(Default)]
struct Backing {
    backing_generation: PlaybackGeneration,
    backing_owner: Option<String>,
    tab_generation: PlaybackGeneration,
    score_id: Option<String>,
    audio: Option<Arc<PathBuf>>,
    track: Option<Arc<Track>>,
    playback: Option<Arc<Playback>>,
    backing_playback_generation: u32,
    guide_cache: Arc<Mutex<Vec<CachedGuide>>>,
    pending_guide: Option<PendingLazyGuide>,
    tab_preview: Option<TabPreview>,
    metronome: Option<Metronome>,
    metro_prefs: MeterPreferences,
    metro_from_tray: bool,
    metro_preset_by_tray: bool,
}

#[derive(Copy, Clone)]
struct MeterPreferences { bpm: i32, beats: u8, volume: f32 }

impl Default for MeterPreferences {
    fn default() -> Self { Self { bpm: 80, beats: 4, volume: 0.526 } }
}

#[derive(Copy, Clone, Serialize)]
pub struct MetronomeStatus { pub(crate) bpm: i32, beats: u8, volume: f32, pub(crate) playing: bool, tray_preset: bool }

impl Backing {
    fn metro_status(&self) -> MetronomeStatus {
        let MeterPreferences { bpm, beats, volume } = self.metro_prefs;
        MetronomeStatus { bpm, beats, volume, playing: self.metronome.is_some(), tray_preset: self.metro_preset_by_tray }
    }

    fn has_active_backing(&self) -> bool {
        self.playback.as_ref().is_some_and(|playback| !playback.finished())
    }

    fn ensure_score(&self, score_id: &str) -> Result<(), String> {
        if self.score_id.as_deref() == Some(score_id) { Ok(()) } else { Err(PLAYBACK_CANCELLED.into()) }
    }

    fn stop_tab_preview(&mut self) {
        self.tab_generation.advance();
        self.tab_preview = None;
    }

    fn ensure_backing_owner(&self, score_id: &str, owner: &str) -> Result<(), String> {
        self.ensure_score(score_id)?;
        if self.backing_owner.as_deref() == Some(owner) { Ok(()) } else { Err(PLAYBACK_CANCELLED.into()) }
    }

    fn claim_backing(&mut self, score_id: &str, owner: &str, expected_generation: Option<u32>) -> Result<u32, String> {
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
        if keep_backing { return None; }
        self.backing_generation.advance();
        self.playback.as_ref().map(|player| {
            player.set_paused(true);
            player.position()
        })
    }

    fn reset_for(&mut self, score_id: Option<String>, audio: Option<PathBuf>) {
        let metro_prefs = self.metro_prefs;
        let metro_from_tray = self.metro_from_tray;
        let metro_preset_by_tray = self.metro_preset_by_tray;
        let metronome = if metro_from_tray { self.metronome.take() } else { None };
        let keep_cache = score_id.is_some() && self.score_id == score_id;
        let guide_cache = if keep_cache {
            Arc::clone(&self.guide_cache)
        } else {
            Arc::default()
        };
        *self = Backing {
            backing_generation: PlaybackGeneration(self.backing_generation.advance()),
            tab_generation: PlaybackGeneration(self.tab_generation.advance()),
            score_id,
            audio: audio.map(Arc::new),
            guide_cache,
            metro_prefs,
            metro_from_tray,
            metro_preset_by_tray,
            metronome,
            ..Backing::default()
        };
    }
}

struct TabPreview {
    playback: Playback,
    timeline: Vec<TabCue>,
    follow_columns: bool,
    count_in_beats: Option<u8>,
    editor_loop: Option<(String, Arc<Vec<TabPlaybackStep>>)>,
    click: Option<Arc<TabClick>>,
    count_in_gain: Option<Arc<AtomicU32>>,
}

struct TabCue {
    start: f64,
    end: f64,
    bar: usize,
    columns: (f64, f64),
}

#[derive(Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum TabPreviewStatus {
    CountIn { beat: u8, total: u8 },
    Playing { bar: usize, column: usize, revision: u32 },
    Finished,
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
            speed_ratio: metadata.speed_ratio.filter(|speed| (0.5..=1.5).contains(speed)),
            track_name: metadata.original_file_name,
        }
    }
}

impl BackingState {
    fn trigger_pending_guide_if_needed(&self) {
        let job = {
            let Ok(mut backing) = self.0.lock() else { return; };
            let cache = Arc::clone(&backing.guide_cache);
            let Some(pending) = backing.pending_guide.as_mut() else { return; };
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
                pending.tone,
                Arc::clone(&pending.slot),
            )
        };
        let (cache, key, steps, bpm, offset, speed, range, tone, slot) = job;
        let _ = std::thread::Builder::new()
            .name("stringnote-guide-lazy".into())
            .spawn(move || {
                if let Ok(rendered) = render_backing_guide_window(steps, bpm, offset, speed, range, tone) {
                    if let Some(track) = &rendered {
                        let _ = slot.set(Arc::clone(track));
                    }
                    store_cached_guide(&cache, key, rendered);
                }
            });
    }

    fn audition_chords(
        &self,
        steps: impl IntoIterator<Item = stringnote_score::TabPlaybackStep>,
        bpm: i32,
        tone: GuitarTone,
    ) -> Result<(), String> {
        let generation = self.2.lock().map_err(|error| error.to_string())?.generation.advance();
        let prepared = Playback::prepare_tab(steps, f64::from(bpm), tone)?;
        let playback = Playback::create_prepared_tab_with_gains(
            &self.1,
            prepared,
            f64::from(bpm),
            false,
            None,
            None,
            Some(Arc::clone(&self.3)),
            false,
            true,
        )?;
        let mut slot = self.2.lock().map_err(|error| error.to_string())?;
        slot.generation.check(generation)?;
        playback.set_paused(false);
        slot.playback = Some(playback);
        Ok(())
    }
}

pub struct TabPreviewRequest {
    pub steps: Vec<stringnote_score::TabPlaybackStep>,
    pub bpm: f64,
    pub tone: GuitarTone,
    pub looping: bool,
    pub count_in: Option<(u8, u8)>,
    pub follow_columns: bool,
    pub editor_session: Option<String>,
    pub click: Option<(Vec<(u8, u8)>, f32)>,
}

impl BackingState {
    pub fn start_tab_preview(&self, request: TabPreviewRequest, generation: u32) -> Result<(), String> {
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
        let timeline = steps.iter().map(|step| {
            let start = elapsed;
            elapsed += step.quarter_beats * 60.0 / bpm;
            TabCue { start, end: elapsed, bar: step.bar, columns: step.columns }
        }).collect();
        let editor_loop = editor_session.filter(|_| follow_columns && looping)
            .map(|session| (session, Arc::new(steps.clone())));
        let click = click.map(|(meters, click_gain)| Arc::new(TabClick {
            meters, guitar_gain: Arc::clone(&self.3), click_gain: Arc::new(AtomicU32::new(click_gain.to_bits())),
        }));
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
            None => Arc::new(Track::open(audio.as_path()).map_err(|error| format!("已保存的伴奏无法播放，可更换音频。{error}"))?),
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
    pub fn toggle_tray_mute(&self) -> bool { self.1.toggle_mute() }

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
            if backing.has_active_backing() { return Err("伴奏播放或暂停时，只能从练琴页开启同步节拍器。".into()); }
            let MeterPreferences { bpm, beats, volume } = backing.metro_prefs;
            backing.metronome = Some(self.1.metronome(bpm, beats, volume)?);
            backing.metro_from_tray = true;
        }
        Ok(backing.metro_status())
    }
}

#[tauri::command]
pub fn metronome_status(state: State<'_, BackingState>) -> Result<MetronomeStatus, String> {
    Ok(state.0.lock().map_err(|error| error.to_string())?.metro_status())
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
        if backing.has_active_backing() { return Err("伴奏播放或暂停时，请在练琴页控制同步节拍器。".into()); }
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
    if !backing.metro_from_tray { backing.metronome = None; }
    drop(backing);
    crate::platform::sync_tray_tooltip(&app);
    Ok(())
}

#[tauri::command]
pub fn set_metronome_volume(state: State<'_, BackingState>, volume: f32) -> Result<(), String> {
    if !(0.0..=1.0).contains(&volume) { return Err("节拍器音量必须在 0 到 1 之间。".into()); }
    let mut backing = state.0.lock().map_err(|error| error.to_string())?;
    if let Some(player) = &backing.metronome { player.set_volume(volume)?; }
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

#[tauri::command]
pub fn begin_tab_preview(state: State<'_, BackingState>, score_id: &str) -> Result<u32, String> {
    let mut backing = state.0.lock().map_err(|error| error.to_string())?;
    backing.ensure_score(score_id)?;
    Ok(backing.tab_generation.advance())
}

#[tauri::command]
pub fn stop_tab_preview(state: State<'_, BackingState>) -> Result<(), String> {
    state.0.lock().map_err(|error| error.to_string())?.stop_tab_preview();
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
        let Some(preview) = backing.tab_preview.as_ref() else { return Ok(()) };
        let Some((current, steps)) = &preview.editor_loop else { return Ok(()) };
        if *current != session || !preview.playback.request_tab_loop(revision) {
            return Ok(());
        }
        (Arc::clone(steps), preview.click.clone())
    };
    let prepared = Playback::prepare_tab_with_click(&steps, bpm, tone, click.as_deref())?;
    let backing = state.0.lock().map_err(|error| error.to_string())?;
    if let Some(preview) = backing.tab_preview.as_ref()
        && preview.editor_loop.as_ref().is_some_and(|(current, _)| *current == session)
    {
        preview.playback.queue_tab_loop(revision, prepared);
    }
    Ok(())
}

#[tauri::command]
pub fn tab_preview_status(state: State<'_, BackingState>) -> Result<TabPreviewStatus, String> {
    let mut backing = state.0.lock().map_err(|error| error.to_string())?;
    let Some(preview) = backing.tab_preview.as_ref().filter(|preview| !preview.playback.finished()) else {
        backing.tab_preview = None;
        return Ok(TabPreviewStatus::Finished);
    };
    let Some((position, revision)) = preview.playback.tab_preview_cursor() else {
        let total = preview.count_in_beats.unwrap_or(1);
        let progress = preview.playback.tab_count_in_progress().unwrap_or(1.0);
        let beat = ((progress * f64::from(total)).floor() as u8).saturating_add(1).min(total);
        return Ok(TabPreviewStatus::CountIn { beat, total });
    };
    let index = preview.timeline.partition_point(|cue| cue.end <= position);
    let cue = preview.timeline.get(index).or_else(|| preview.timeline.last())
        .ok_or("六线谱试听时间线为空。")?;
    let column = if preview.follow_columns && cue.end > cue.start {
        let progress = ((position - cue.start) / (cue.end - cue.start)).clamp(0.0, 1.0);
        (cue.columns.0 + (cue.columns.1 - cue.columns.0) * progress)
            .floor().min(cue.columns.1.ceil() - 1.0).max(cue.columns.0.floor())
    } else {
        cue.columns.0.floor()
    };
    Ok(TabPreviewStatus::Playing { bar: cue.bar, column: column as usize, revision })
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
    position: f64,
    guide_visits: Vec<GuideVisit>,
    guide_first_note: Option<f64>,
}

#[derive(Serialize)]
struct GuideVisit {
    section: usize,
    bar: usize,
    start: f64,
    end: f64,
    columns: Vec<(f64, f64, f64, f64)>,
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
            if !step.is_rest && (!step.notes.is_empty() || step.strike == stringnote_score::TabStrike::Slap) {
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
                visits.push(GuideVisit { section: *section, bar: step.bar, start, end, columns: vec![column] });
                previous = Some(step.visit);
            }
        }
    }
    (visits, first_note)
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct GuideRequest {
    score_id: String,
    revision: i64,
    section: Option<usize>,
    tone: String,
}

pub(super) fn guitar_tone(tone: &str) -> Result<GuitarTone, String> {
    match tone {
        "steel" => Ok(GuitarTone::Steel),
        "nylon" => Ok(GuitarTone::Nylon),
        "electric" => Ok(GuitarTone::Electric),
        "overdrive" => Ok(GuitarTone::Overdrive),
        other => Err(format!("不支持的吉他音色：{other}")),
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BackingGuidePreview {
    guide_visits: Vec<GuideVisit>,
    guide_first_note: Option<f64>,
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

struct GuideResolveContext<'a> {
    speed: f32,
    range: (f64, f64),
    cache: &'a Mutex<Vec<CachedGuide>>,
}

struct PreparedSync {
    sync: BackingSync,
    visits: Vec<GuideVisit>,
    first_note: Option<f64>,
    pending_lazy: Option<PendingLazyGuide>,
}

impl SyncRequest {
    fn prepare(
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
            let tone = guitar_tone(&guide.tone)?;
            let json = library
                .lock()
                .map_err(|error| error.to_string())?
                .export_score(&guide.score_id, guide.revision)
                .map_err(|error| error.to_string())?;
            let score: Score = decode_json(json.as_bytes()).map_err(|error| error.to_string())?;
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
                    tone,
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
                    if !has_playable || req_end <= 0.0 {
                        store_cached_guide(ctx.cache, key, None);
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
                        });
                        Some(BackingGuideInput::Prepared(slot, guitar_gain))
                    } else {
                        let rendered = render_backing_guide_window(
                            steps,
                            self.bpm,
                            self.offset,
                            ctx.speed,
                            ctx.range,
                            tone,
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
                Some(BackingGuideInput::Steps(steps, tone, guitar_gain))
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

#[tauri::command]
pub fn begin_backing(state: State<'_, BackingState>, score_id: &str, owner: &str, expected_generation: Option<u32>) -> Result<u32, String> {
    state.0.lock().map_err(|error| error.to_string())?.claim_backing(score_id, owner, expected_generation)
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
    let BackingRequest { generation, speed, loop_range, volume, sync, paused, position } = request;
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
        None => Arc::new(Track::open(audio.as_path()).map_err(|error| format!("已保存的伴奏无法播放，可更换音频。{error}"))?),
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
                Some(GuideResolveContext { speed, range, cache: &guide_cache }),
            )?;
            (Some(prepared.sync), prepared.visits, prepared.first_note, prepared.pending_lazy)
        }
        None => (None, Vec::new(), None, None),
    };
    state.0.lock().map_err(|error| error.to_string())?.backing_generation.check(generation)?;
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
    if !paused { playback.set_paused(false); }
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
    if !(0.0..=1.0).contains(&volume) { return Err("伴奏音量必须在 0 到 1 之间。".into()); }
    let backing = state.0.lock().map_err(|error| error.to_string())?;
    if let Some(player) = &backing.playback { player.set_volume(volume)?; }
    Ok(())
}

#[tauri::command]
pub fn pause_backing(state: State<'_, BackingState>, paused: bool, generation: u32) -> Result<(), String> {
    let backing = state.0.lock().map_err(|error| error.to_string())?;
    backing.backing_generation.check(generation)?;
    let playback = backing.playback.as_ref().ok_or("伴奏尚未开始播放。")?;
    playback.set_paused(paused);
    Ok(())
}

#[tauri::command]
pub fn stop_backing(state: State<'_, BackingState>, score_id: &str, owner: &str) -> Result<(), String> {
    state.0.lock().map_err(|error| error.to_string())?.stop_backing_if_owner(score_id, owner);
    Ok(())
}

#[tauri::command(async)]
pub fn seek_backing(state: State<'_, BackingState>, score_id: &str, owner: &str, seconds: f64) -> Result<(), String> {
    let playback = {
        let backing = state.0.lock().map_err(|error| error.to_string())?;
        backing.ensure_backing_owner(score_id, owner)?;
        backing.backing_generation.check(backing.backing_playback_generation)?;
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

#[cfg(test)]
mod backing_ownership_tests {
    use super::*;

    fn sample_meta(name: &str) -> BackingMetadata {
        BackingMetadata {
            schema_version: 1,
            title: name.into(),
            audio_entry: format!("audio/{name}"),
            original_file_name: name.into(),
            base_bpm: 96,
            sync_offset_sec: 0.0,
            loop_a_sec: Some(0.2),
            loop_b_sec: Some(0.8),
            speed_ratio: Some(1.0),
            detected_key: "G".into(),
            user_key: "G".into(),
            is_minor: false,
        }
    }

    const SAMPLE_RATE: u32 = 16_000;
    const LOOP_START: u32 = SAMPLE_RATE / 5;
    const LOOP_END: u32 = SAMPLE_RATE * 4 / 5;

    fn make_pcm_wav(sample_at: impl Fn(u32) -> i16) -> Vec<u8> {
        let sample_rate = SAMPLE_RATE;
        let frames = SAMPLE_RATE * 2;
        let data_bytes = frames * 2;
        let mut wav = Vec::with_capacity(44 + data_bytes as usize);
        wav.extend_from_slice(b"RIFF");
        wav.extend_from_slice(&(36 + data_bytes).to_le_bytes());
        wav.extend_from_slice(b"WAVE");
        wav.extend_from_slice(b"fmt ");
        wav.extend_from_slice(&16u32.to_le_bytes());
        wav.extend_from_slice(&1u16.to_le_bytes()); // PCM
        wav.extend_from_slice(&1u16.to_le_bytes()); // mono
        wav.extend_from_slice(&sample_rate.to_le_bytes());
        wav.extend_from_slice(&(sample_rate * 2).to_le_bytes());
        wav.extend_from_slice(&2u16.to_le_bytes());
        wav.extend_from_slice(&16u16.to_le_bytes());
        wav.extend_from_slice(b"data");
        wav.extend_from_slice(&data_bytes.to_le_bytes());
        for i in 0..frames {
            wav.extend_from_slice(&sample_at(i).to_le_bytes());
        }
        wav
    }

    #[test]
    fn clear_if_score_preserves_other_active_score_and_clears_matching_score() {
        let state = BackingState::default();
        let path_a = PathBuf::from("song-a.wav");
        state
            .replace(Some("song-a".into()), Some(path_a.clone()), Some(sample_meta("a.wav")))
            .expect("activate song-a");

        let audio_before = state
            .0
            .lock()
            .unwrap()
            .audio
            .clone()
            .expect("song-a audio should be active");

        // Deleting non-active song-b must not clear or replace song-a's backing state.
        assert!(!state.clear_if_score("song-b").expect("clear song-b"));
        {
            let guard = state.0.lock().unwrap();
            assert_eq!(guard.score_id.as_deref(), Some("song-a"));
            let audio_after = guard.audio.as_ref().expect("song-a audio must remain");
            assert!(Arc::ptr_eq(&audio_before, audio_after));
        }

        // Deleting active song-a clears ownership and backing atomically under the same lock.
        assert!(state.clear_if_score("song-a").expect("clear song-a"));
        {
            let guard = state.0.lock().unwrap();
            assert_eq!(guard.score_id, None);
            assert!(guard.audio.is_none());
            assert!(guard.track.is_none());
            assert!(guard.playback.is_none());
        }

        // Switching to song-c installs fresh ownership without bleed.
        state
            .replace(Some("song-c".into()), Some(PathBuf::from("song-c.wav")), Some(sample_meta("c.wav")))
            .expect("activate song-c");
        {
            let guard = state.0.lock().unwrap();
            assert_eq!(guard.score_id.as_deref(), Some("song-c"));
            assert_eq!(guard.audio.as_deref(), Some(&PathBuf::from("song-c.wav")));
        }
    }

    struct IsolatedDir(PathBuf);
    impl IsolatedDir {
        fn new(tag: &str) -> Self {
            let stamp = std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap_or_default()
                .as_nanos();
            let path = std::env::temp_dir().join(format!(
                "stringnote-{tag}-{}-{stamp}",
                std::process::id()
            ));
            std::fs::create_dir_all(&path).expect("create temp dir");
            Self(path)
        }
    }
    impl Drop for IsolatedDir {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    #[test]
    fn isolated_library_edits_preserve_playing_loop_until_the_active_score_is_deleted() {
        let dir = IsolatedDir::new("backing-regression");
        let mut library = Library::open(&dir.0).expect("open isolated library");
        let make_entry = |lib: &mut Library, title: &str, wav: Vec<u8>| {
            let mut score = Score::new_lyric_score();
            score.title = title.into();
            lib.import(stringnote_score::PracticePack {
                score,
                audio: Some(wav),
                backing: Some(sample_meta(&format!("{title}.wav"))),
            })
            .expect("import synthetic WAV")
        };

        // Mark both ends of A's loop and give both outside regions a third value.
        // Reading past the marker at B must return to A's positive prefix, not
        // keep playing the underlying file or report a clock-only wrap.
        let midpoint = (LOOP_START + LOOP_END) / 2;
        let song_a = make_entry(&mut library, "松风晴日", make_pcm_wav(|frame| {
            if !(LOOP_START..LOOP_END).contains(&frame) {
                24_000
            } else if frame < midpoint {
                6_000
            } else {
                -9_000
            }
        }));
        let song_b = make_entry(&mut library, "海边灯塔", make_pcm_wav(|_| -18_000));
        let song_c = make_entry(&mut library, "深夜星轨", make_pcm_wav(|_| 2_000));
        let library = Mutex::new(library);

        let (audio, outputs) = AudioOutput::in_memory();
        let state = BackingState(
            Mutex::default(),
            audio,
            Mutex::default(),
            Arc::new(AtomicU32::new(0.78_f32.to_bits())),
        );
        let activate_song = |id: &str| {
            let entry = library.lock().unwrap().load_for_playback(id).expect("read song and backing");
            crate::activate(entry, &state).expect("activate song")
        };
        let start_song = |id: &str| {
            let imported = activate_song(id);
            let settings = imported.backing.expect("song has backing");
            let generation = state.0.lock().unwrap().claim_backing(id, "practice-view", None).unwrap();
            let started = start_backing_for_state(&state, &library, BackingRequest {
                generation,
                speed: settings.speed_ratio.unwrap_or(1.0) as f32,
                loop_range: settings.loop_a.zip(settings.loop_b),
                volume: 1.0,
                sync: None,
                paused: false,
                position: None,
            })
            .expect("decode and play with the in-memory Rodio player");
            assert_eq!(started.position, 0.2);
            generation
        };

        let generation_a = start_song(&song_a.id);
        let mut samples = outputs.try_recv().expect("created A's sample stream");
        let decoded_a = state.0.lock().unwrap().track.clone().expect("cached A");
        let a_position = || {
            let guard = state.0.lock().unwrap();
            guard.ensure_backing_owner(&song_a.id, "practice-view").unwrap();
            guard.backing_generation.check(generation_a).unwrap();
            assert!(Arc::ptr_eq(guard.track.as_ref().expect("still have track A"), &decoded_a));
            let playback = guard.playback.as_ref().expect("A still playing");
            assert!(!playback.finished());
            playback.position()
        };
        let mut rendered = Vec::new();
        let rate = SAMPLE_RATE as usize;
        let loop_frames = (LOOP_END - LOOP_START) as usize;
        let mut render_until = |end: usize| {
            let frames = end - rendered.len();
            rendered.extend(samples.by_ref().take(frames));
            assert_eq!(rendered.len(), end, "playback stopped before requested sample");
        };
        render_until(rate / 10);
        let initial = a_position();
        // Rodio polls its displayed position in blocks.
        // Treat it as a cursor with tolerance; the PCM boundary checks below are exact.
        assert!((0.275..0.325).contains(&initial), "expected A at 0.3 s, got {initial}");

        // Delete dialog opens and cancels: only read B metadata, never activate B.
        let meta_b = library.lock().unwrap().score_meta(&song_b.id).expect("peek B");
        assert_eq!(meta_b.title, "海边灯塔");
        assert_eq!(a_position(), initial, "opening/cancelling B must not touch A's clock");
        render_until(rate * 28 / 100);
        let after_peek = a_position();
        assert!((0.455..0.505).contains(&after_peek), "A must continue playing, got {after_peek}");

        // Favorite a non-active song and continue pulling from the same A mixer.
        let edited_b = library.lock().unwrap().edit(&meta_b.id, meta_b.revision, |score| {
            score.set_favorite(true);
            Ok(())
        }).expect("favorite B");
        assert!(library.lock().unwrap().score_meta(&song_b.id).unwrap().favorite);
        assert_eq!(a_position(), after_peek);
        render_until(rate * 55 / 100);
        let before_wrap = a_position();
        assert!((0.725..0.775).contains(&before_wrap), "A must approach B=0.8, got {before_wrap}");

        library.lock().unwrap().delete_score(&meta_b.id, edited_b.revision).expect("delete B");
        assert!(!state.clear_if_score(&meta_b.id).expect("do not clear A on B delete"));
        assert!(library.lock().unwrap().score_meta(&meta_b.id).is_err(), "B must be deleted");
        assert_eq!(a_position(), before_wrap);
        render_until(loop_frames + rate / 20);
        let after_wrap = a_position();
        assert!((0.225..0.275).contains(&after_wrap), "A must wrap from 0.8 to 0.2, got {after_wrap}");
        render_until(loop_frames * 2);
        assert!((0.18..0.19).contains(&rendered[0]),
            "start at A marker, not outside-loop marker: {}", rendered[0]);
        assert!(rendered[loop_frames - 1] < -0.27, "reach the last sample before B=0.8");
        assert_eq!(rendered[loop_frames], rendered[0], "first sample after B repeats A");
        assert_eq!(&rendered[..loop_frames], &rendered[loop_frames..], "A must play two identical full passes");

        library.lock().unwrap().delete_score(&song_a.id, song_a.revision).expect("delete A");
        assert!(state.clear_if_score(&song_a.id).expect("clear A"));
        {
            let guard = state.0.lock().unwrap();
            assert!(guard.score_id.is_none() && guard.backing_owner.is_none());
            assert!(guard.audio.is_none() && guard.track.is_none() && guard.playback.is_none());
            assert!(guard.backing_generation.check(generation_a).is_err(), "a stale A request cannot recover");
        }
        assert!(samples.by_ref().take(rate / 10).count() < rate / 10, "deleted A must stop producing samples");
        let generation_c = start_song(&song_c.id);
        assert_ne!(generation_a, generation_c);
        let mut samples = outputs.try_recv().expect("created C's sample stream");
        for _ in 0..rate / 20 {
            let sample = samples.next().expect("C produces new audio");
            assert!((0.060..0.063).contains(&sample), "only C's samples may be played, got {sample}");
        }
        eprintln!("IN_MEMORY_LOOP_REGRESSION_PASS before_wrap={before_wrap:.3}s after_wrap={after_wrap:.3}s");
    }
}

#[cfg(test)]
mod playback_generation_tests {
    use super::Backing;

    #[test]
    fn stop_or_new_request_invalidates_slow_preparations() {
        let mut state = Backing::default();
        let old_tab = state.tab_generation.advance();
        let newer_tab = state.tab_generation.advance();
        assert!(state.tab_generation.check(old_tab).is_err());
        assert!(state.tab_generation.check(newer_tab).is_ok());
        state.stop_tab_preview();
        assert!(state.tab_generation.check(newer_tab).is_err());

        state.reset_for(Some("A".into()), None);
        let old_backing = state.claim_backing("A", "old-component", None).unwrap();
        let newer_backing = state.claim_backing("A", "new-component", None).unwrap();
        assert!(state.backing_generation.check(old_backing).is_err());
        state.stop_backing_if_owner("A", "old-component");
        assert!(state.backing_generation.check(newer_backing).is_ok(), "cleanup of the old component must not stop the new player of the same song");
        state.stop_backing_if_owner("A", "new-component");
        assert!(state.backing_generation.check(newer_backing).is_err());
    }

    #[test]
    fn changing_score_cancels_both_pending_players_even_when_switching_back() {
        let mut state = Backing::default();
        state.reset_for(Some("A".into()), None);
        let a_tab = state.tab_generation.advance();
        let a_backing = state.backing_generation.advance();
        state.reset_for(Some("B".into()), None);
        assert!(state.ensure_score("A").is_err());
        state.reset_for(Some("A".into()), None);
        assert!(state.tab_generation.check(a_tab).is_err());
        assert!(state.backing_generation.check(a_backing).is_err());
    }

    #[test]
    fn focus_loss_cancels_a_delayed_reconfiguration_or_resume() {
        let mut state = Backing::default();
        state.reset_for(Some("A".into()), None);
        let tab = state.tab_generation.advance();
        let playing = state.claim_backing("A", "widget", None).unwrap();
        state.interrupt(true);
        assert!(state.tab_generation.check(tab).is_err());
        assert!(state.backing_generation.check(playing).is_ok(), "explicit background playback survives Home");

        let reconfiguring = state.claim_backing("A", "widget", Some(playing)).unwrap();
        state.interrupt(false);
        assert!(state.backing_generation.check(reconfiguring).is_err());
        assert!(state.backing_generation.check(playing).is_err());

        assert!(state.claim_backing("A", "widget", Some(reconfiguring)).is_err());
        let explicit_resume = state.claim_backing("A", "widget", None).unwrap();
        assert!(state.backing_generation.check(explicit_resume).is_ok());
    }

    #[test]
    fn guide_cache_reuses_full_render_and_muted_start_defers_synthesis() {
        use super::*;
        let dir = std::env::temp_dir().join(format!("stringnote-guide-cache-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let mut library = Library::open(&dir).expect("open library");
        let raw_score = br#"{"Title":"CacheTest","Bpm":120,"TabSections":[{"Title":"Solo","ColumnsPerBar":8,"Bars":[{"Notes":[{"Column":0,"StringIndex":0,"Fret":"5"}]}]}]}"#;
        let score: Score = decode_json(raw_score).expect("decode score");
        let rate = 16_000u32;
        let pcm: Vec<u8> = (0..rate * 2).flat_map(|_| 0i16.to_le_bytes()).collect();
        let mut wav = Vec::new();
        wav.extend(b"RIFF");
        wav.extend((36 + pcm.len() as u32).to_le_bytes());
        wav.extend(b"WAVEfmt ");
        wav.extend(16u32.to_le_bytes());
        wav.extend(1u16.to_le_bytes());
        wav.extend(1u16.to_le_bytes());
        wav.extend(rate.to_le_bytes());
        wav.extend((rate * 2).to_le_bytes());
        wav.extend(2u16.to_le_bytes());
        wav.extend(16u16.to_le_bytes());
        wav.extend(b"data");
        wav.extend((pcm.len() as u32).to_le_bytes());
        wav.extend(pcm);
        let meta = BackingMetadata {
            schema_version: 1,
            title: "CacheTest".into(),
            audio_entry: "audio/test.wav".into(),
            original_file_name: "test.wav".into(),
            base_bpm: 120,
            sync_offset_sec: 0.0,
            loop_a_sec: None,
            loop_b_sec: None,
            speed_ratio: Some(1.0),
            detected_key: "C".into(),
            user_key: "C".into(),
            is_minor: false,
        };
        let opened = library
            .import(stringnote_score::PracticePack {
                score,
                audio: Some(wav),
                backing: Some(meta),
            })
            .expect("import score with backing");
        let revision = opened.revision;
        let entry = library.load_for_playback(&opened.id).expect("load for playback");
        let library = Mutex::new(library);
        let (output, _rx) = AudioOutput::in_memory();
        let state = BackingState(
            Mutex::default(),
            output,
            Mutex::default(),
            Arc::new(AtomicU32::new(0.0f32.to_bits())),
        );
        crate::activate(entry, &state).expect("activate song");

        let make_sync = || Some(SyncRequest {
            bpm: 120,
            offset: 0.0,
            click: None,
            guide: Some(GuideRequest {
                score_id: opened.id.clone(),
                revision,
                section: None,
                tone: "steel".into(),
            }),
        });

        // 1. Muted start skips synthesis and stores a pending lazy guide.
        let gen1 = state.0.lock().unwrap().claim_backing(&opened.id, "ui", None).unwrap();
        start_backing_for_state(
            &state,
            &library,
            BackingRequest {
                generation: gen1,
                speed: 1.0,
                loop_range: None,
                volume: 0.8,
                sync: make_sync(),
                paused: true,
                position: Some(0.5),
            },
        )
        .expect("muted start");
        {
            let guard = state.0.lock().unwrap();
            assert!(guard.pending_guide.is_some(), "muted start should defer guide synthesis");
            assert!(guard.guide_cache.lock().unwrap().is_empty(), "cache stays empty while muted");
        }

        // 2. Unmuting triggers lazy synthesis and populates the cache.
        state.3.store(0.7f32.to_bits(), Ordering::Relaxed);
        state.trigger_pending_guide_if_needed();
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(5);
        while state.0.lock().unwrap().guide_cache.lock().unwrap().is_empty() {
            assert!(std::time::Instant::now() < deadline, "lazy guide synthesis timed out");
            std::thread::sleep(std::time::Duration::from_millis(10));
        }

        // 3. Replaying an A-B subset reuses the exact cached Arc<PreparedTrack>.
        let first_ptr = {
            let guard = state.0.lock().unwrap();
            let cache = guard.guide_cache.lock().unwrap();
            Arc::as_ptr(cache[0].track.as_ref().unwrap())
        };
        let gen2 = state.0.lock().unwrap().claim_backing(&opened.id, "ui", Some(gen1)).unwrap();
        let started = start_backing_for_state(
            &state,
            &library,
            BackingRequest {
                generation: gen2,
                speed: 1.0,
                loop_range: Some((0.2, 1.2)),
                volume: 0.8,
                sync: make_sync(),
                paused: true,
                position: Some(0.5),
            },
        )
        .expect("cached subset start");
        assert!((started.position - 0.5).abs() < 1e-6);
        let second_ptr = {
            let guard = state.0.lock().unwrap();
            let cache = guard.guide_cache.lock().unwrap();
            Arc::as_ptr(cache[0].track.as_ref().unwrap())
        };
        assert_eq!(first_ptr, second_ptr, "subset A-B replay must reuse the cached guide buffer");

        let _ = std::fs::remove_dir_all(&dir);
    }
}
