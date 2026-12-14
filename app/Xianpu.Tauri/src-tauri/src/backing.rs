use serde::{Deserialize, Serialize};
use std::{
    path::PathBuf,
    sync::{Arc, Mutex, atomic::{AtomicU32, Ordering}},
};
use stringnote_audio::{AudioOutput, BackingSync, GuitarTone, Metronome, Playback, TabClick, Track};
use stringnote_library::Library;
use stringnote_score::{BackingMetadata, Score, TabPlaybackStep, decode_json};
use tauri::{AppHandle, Emitter, State};

pub struct BackingState(
    Mutex<Backing>, AudioOutput, Mutex<Option<Playback>>, Arc<AtomicU32>,
    #[cfg(target_os = "android")] AndroidPreviewEpoch,
    #[cfg(target_os = "android")] AndroidPreviewEpoch,
);

#[cfg(any(target_os = "android", test))]
#[derive(Default)]
struct AndroidPreviewEpoch(AtomicU32);

#[cfg(any(target_os = "android", test))]
impl AndroidPreviewEpoch {
    fn current(&self) -> u32 { self.0.load(Ordering::Acquire) }
    fn cancel(&self) { self.0.fetch_add(1, Ordering::AcqRel); }
    fn accepts(&self, before: u32) -> bool { self.current() == before }
}

#[cfg(target_os = "android")]
impl BackingState {
    pub(crate) fn backing_finished(&self) -> Option<bool> {
        self.0.lock().ok()?.playback.as_ref().map(Playback::finished)
    }

    pub(crate) fn pause_for_background(&self, app: &AppHandle, keep_backing: bool) -> Result<Option<f64>, String> {
        self.4.cancel();
        if !keep_backing { self.5.cancel(); }
        let (position, status) = {
            let mut state = self.0.lock().map_err(|error| error.to_string())?;
            state.tab_preview = None;
            state.metronome = None;
            let position = state.playback.as_ref().filter(|_| !keep_backing).map(|player| {
                player.set_paused(true);
                player.position()
            });
            (position, state.metro_status())
        };
        *self.2.lock().map_err(|error| error.to_string())? = None;
        let _ = app.emit("stringnote-metronome-changed", status);
        Ok(position)
    }
}

impl Default for BackingState {
    fn default() -> Self {
        Self(Mutex::default(), AudioOutput::default(), Mutex::default(), Arc::new(AtomicU32::new(0.78_f32.to_bits())),
            #[cfg(target_os = "android")] AndroidPreviewEpoch::default(),
            #[cfg(target_os = "android")] AndroidPreviewEpoch::default())
    }
}

#[tauri::command]
pub fn set_score_audition_volume(state: State<'_, BackingState>, volume: f32) -> Result<(), String> {
    if !volume.is_finite() || !(0.0..=1.0).contains(&volume) {
        return Err("试听音量必须在 0 到 1 之间。".into());
    }
    state.3.store(volume.to_bits(), Ordering::Relaxed);
    {
        let chords = state.2.lock().map_err(|error| error.to_string())?;
        if let Some(player) = chords.as_ref() {
            player.set_volume(volume)?;
        }
    }
    let backing = state.0.lock().map_err(|error| error.to_string())?;
    if let Some(preview) = backing.tab_preview.as_ref().filter(|preview| preview.click.is_none()) {
        preview.playback.set_volume(volume)?;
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
    *state.2.lock().map_err(|error| error.to_string())? = None;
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

#[derive(Default)]
struct Backing {
    audio: Option<Arc<PathBuf>>,
    track: Option<Arc<Track>>,
    playback: Option<Playback>,
    tab_preview: Option<TabPreview>,
    metronome: Option<Metronome>,
    metro_prefs: MeterPreferences,
    metro_from_tray: bool,
    metro_preset_by_tray: bool,
}

#[derive(Copy, Clone)]
struct MeterPreferences { bpm: i32, beats: u8, volume: f32 }

impl Default for MeterPreferences {
    fn default() -> Self { Self { bpm: 80, beats: 4, volume: 0.85 } }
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
}

struct TabPreview {
    playback: Playback,
    timeline: Vec<TabCue>,
    follow_columns: bool,
    count_in_beats: Option<u8>,
    editor_loop: Option<(String, Arc<Vec<TabPlaybackStep>>)>,
    click: Option<Arc<TabClick>>,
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
    fn audition_chords(
        &self,
        steps: impl IntoIterator<Item = stringnote_score::TabPlaybackStep>,
        bpm: i32,
        tone: GuitarTone,
    ) -> Result<(), String> {
        let mut current = self.2.lock().map_err(|error| error.to_string())?;
        let playback = Playback::preview_tab(&self.1, steps, f64::from(bpm), tone, false, None)?;
        playback.set_volume(f32::from_bits(self.3.load(Ordering::Relaxed)))?;
        *current = Some(playback);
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
    #[cfg(target_os = "android")]
    pub(crate) fn tab_preview_epoch(&self) -> u32 { self.4.current() }

    pub fn start_tab_preview(&self, request: TabPreviewRequest,
        #[cfg(target_os = "android")] started_at: u32,
    ) -> Result<(), String> {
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
        let guitar_gain = f32::from_bits(self.3.load(Ordering::Relaxed));
        let click = click.map(|(meters, click_gain)| Arc::new(TabClick {
            meters, guitar_gain: Arc::clone(&self.3), click_gain: Arc::new(AtomicU32::new(click_gain.to_bits())),
        }));
        let prepared = Playback::prepare_tab_with_click(&steps, bpm, tone, click.as_deref())?;
        #[cfg(target_os = "android")]
        let mut backing = self.0.lock().map_err(|error| error.to_string())?;
        #[cfg(target_os = "android")]
        if !self.4.accepts(started_at) {
            return Err("试听已被系统中断。".into());
        }
        let playback = Playback::start_prepared_tab(&self.1, prepared, bpm, looping, count_in, editor_loop.is_some())?;
        #[cfg(not(target_os = "android"))]
        let mut backing = self.0.lock().map_err(|error| error.to_string())?;
        playback.set_volume(if click.is_some() { 1.0 } else { guitar_gain })?;
        backing.tab_preview = Some(TabPreview { playback, timeline, follow_columns, click,
            count_in_beats: count_in.map(|(beats, _)| beats).filter(|beats| *beats > 0),
            editor_loop,
        });
        Ok(())
    }

    pub fn replace(
        &self,
        audio: Option<PathBuf>,
        metadata: Option<BackingMetadata>,
    ) -> Result<Option<BackingInfo>, String> {
        let info = audio.as_ref().and(metadata).map(BackingInfo::from);
        {
            let mut backing = self.0.lock().map_err(|error| error.to_string())?;
            let metro_prefs = backing.metro_prefs;
            let metro_from_tray = backing.metro_from_tray;
            let metronome = if metro_from_tray { backing.metronome.take() } else { None };
            *backing = Backing {
                audio: audio.map(Arc::new), metro_prefs, metro_from_tray, metronome,
                ..Backing::default()
            };
        }
        *self.2.lock().map_err(|error| error.to_string())? = None;
        Ok(info)
    }

    pub fn validate_loop_end(&self, end: f64) -> Result<(), String> {
        if end > self.track_duration()? {
            return Err("B 点不能超过伴奏时长。".into());
        }
        Ok(())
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
            None => Arc::new(Track::open(audio.as_path())?),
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
    Ok(())
}

#[tauri::command]
pub fn release_score_metronome(state: State<'_, BackingState>) -> Result<(), String> {
    let mut backing = state.0.lock().map_err(|error| error.to_string())?;
    if !backing.metro_from_tray { backing.metronome = None; }
    Ok(())
}

#[tauri::command]
pub fn set_metronome_volume(state: State<'_, BackingState>, volume: f32) -> Result<(), String> {
    if !(0.0..=1.0).contains(&volume) { return Err("节拍器音量必须在 0 到 1 之间。".into()); }
    let mut backing = state.0.lock().map_err(|error| error.to_string())?;
    if let Some(player) = &backing.metronome { player.set_volume(volume)?; }
    if let Some(click) = backing.tab_preview.as_ref().and_then(|preview| preview.click.as_ref()) {
        click.click_gain.store(volume.to_bits(), Ordering::Relaxed);
    }
    backing.metro_prefs.volume = volume;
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
    let (_, guide_visits, guide_first_note) = SyncRequest {
        bpm,
        offset,
        click: None,
        guide: Some(GuideRequest {
            score_id: score_id.into(),
            revision,
            section,
            tone: "steel".into(),
        }),
    }.prepare(&library, Arc::default())?;
    Ok(BackingGuidePreview { guide_visits, guide_first_note })
}

impl SyncRequest {
    fn prepare(self, library: &Mutex<Library>, guitar_gain: Arc<AtomicU32>) -> Result<(BackingSync, Vec<GuideVisit>, Option<f64>), String> {
        if !(24..=240).contains(&self.bpm) || !(-600.0..=36_000.0).contains(&self.offset) {
            return Err("同步需要有效的基准 BPM 和同步偏移。".into());
        }
        let mut visits = Vec::new();
        let mut first_note = None;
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
            Some((sections.into_iter().flat_map(|(_, steps)| steps).collect(), tone, guitar_gain))
        } else {
            None
        };
        Ok((BackingSync {
            bpm: self.bpm,
            offset: self.offset,
            click: self.click,
            guide,
        }, visits, first_note))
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
    #[cfg(target_os = "android")]
    let epoch = state.5.current();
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
    let (sync, guide_visits, guide_first_note) = match sync {
        Some(request) => {
            let (sync, visits, first_note) = request.prepare(&library, Arc::clone(&state.3))?;
            (Some(sync), visits, first_note)
        }
        None => (None, Vec::new(), None),
    };
    let playback = Playback::start_backing(
        &state.1,
        &track,
        speed,
        loop_range,
        volume.unwrap_or(1.0),
        sync,
        true,
    )?;
    let mut backing = state.0.lock().map_err(|error| error.to_string())?;
    if !backing
        .audio
        .as_ref()
        .is_some_and(|current| Arc::ptr_eq(current, &audio))
    {
        return Err("伴奏已更换。".into());
    }
    #[cfg(target_os = "android")]
    if !state.5.accepts(epoch) { return Err("伴奏已被系统中断，请回到弦笺后重新播放。".into()); }
    // Commit the new source while paused. Drop the old sources before unpausing it.
    backing.metronome = None;
    backing.metro_from_tray = false;
    backing.tab_preview = None;
    backing.playback = None;
    if !paused.unwrap_or(false) { playback.set_paused(false); }
    backing.playback = Some(playback);
    let duration = track.duration();
    backing.track = Some(track);
    Ok(BackingStart {
        duration,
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

#[cfg(test)]
mod android_preview_tests {
    use super::AndroidPreviewEpoch;

    #[test]
    fn interruption_discards_slow_preview_from_previous_foreground() {
        let epoch = AndroidPreviewEpoch::default();
        let slow_preview = epoch.current();
        assert!(epoch.accepts(slow_preview));
        epoch.cancel();
        assert!(!epoch.accepts(slow_preview));
        let next = epoch.current();
        assert!(epoch.accepts(next));
        epoch.cancel();
        assert!(!epoch.accepts(next));
    }
}
