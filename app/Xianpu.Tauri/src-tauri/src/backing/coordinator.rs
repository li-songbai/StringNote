//! Native audio coordination layer.
//!
//! Enforces playback ownership, monotonic score activation & generation tokens,
//! explicit cross-source coexistence rules (backing, tab preview, standalone/tray
//! metronome, and short guitar audition), Android/background interruption handling,
//! and idle audio device/cache release. Source-specific startup and rendering logic
//! live in sibling modules (`backing_track`, `tab_preview`, `metronome`, `audition`,
//! `guide_cache`).

use super::{
    backing_track::BackingInfo,
    guide_cache::{CachedGuide, PendingLazyGuide},
    metronome::{MeterPreferences, MetronomeStatus},
    tab_preview::{TabPreview, TabPreviewCache},
};
use serde::Serialize;
use std::{
    collections::VecDeque,
    path::PathBuf,
    sync::{
        Arc, Mutex,
        atomic::{AtomicU32, Ordering},
    },
};
use stringnote_audio::{AudioOutput, GuitarTone, Metronome, Playback, Track};
use stringnote_score::BackingMetadata;
#[cfg(target_os = "android")]
use tauri::{AppHandle, Emitter};
use tauri::State;

pub(crate) const PLAYBACK_CANCELLED: &str = "播放操作已取消，请重新播放。";
const MAX_RECENT_DELETED_SCORES: usize = 64;

/// Coordinates all native audio sources and shared output state.
///
/// # Lock Ordering Invariant
/// - Never hold `Mutex<Library>` and `BackingState.0` (`Mutex<Backing>`) simultaneously.
/// - Within `BackingState`, always release `BackingState.0` before acquiring `BackingState.2`
///   (`Mutex<AuditionSlot>`), and never acquire `BackingState.0` while holding `BackingState.2`.
/// - Heavy file I/O (`Track::open`, disk reads), audio decoding, and soundfont synthesis must
///   run outside `Mutex<Library>`, `BackingState.0`, and `BackingState.2`.
/// - No synchronous `MutexGuard` may ever be held across an `.await` point.
pub struct BackingState(
    pub(super) Mutex<Backing>,
    pub(super) AudioOutput,
    pub(super) Mutex<AuditionSlot>,
    pub(super) Arc<AtomicU32>,
);

#[derive(Default)]
pub(super) struct AuditionSlot {
    pub(super) generation: PlaybackGeneration,
    pub(super) playback: Option<Playback>,
}

impl AuditionSlot {
    pub(super) fn clear(&mut self) {
        self.generation.advance();
        self.playback = None;
    }

    pub(super) fn is_active(&self) -> bool {
        self.playback
            .as_ref()
            .is_some_and(|playback| !playback.finished())
    }
}

// A request reserves its generation before any asynchronous preparation. Cancellation
// and final publication both happen under the Backing lock on every platform.
#[derive(Default)]
pub(super) struct PlaybackGeneration(pub(super) u32);

impl PlaybackGeneration {
    pub(super) fn advance(&mut self) -> u32 {
        self.0 = self.0.wrapping_add(1);
        self.0
    }

    pub(super) fn check(&self, generation: u32) -> Result<(), String> {
        if self.0 == generation {
            Ok(())
        } else {
            Err(PLAYBACK_CANCELLED.into())
        }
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

/// Classifies why playback was interrupted so recovery policy is explicit and auditable.
#[cfg(any(target_os = "android", test))]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum InterruptionKind {
    /// Short transient OS audio focus loss (e.g. incoming notification/call, or pause-when-ducked).
    /// Only this kind may arm auto-resume, and only if backing was actively playing.
    TransientFocusLoss,
    /// Permanent focus loss to another media app — never auto-resume.
    PermanentFocusLoss,
    /// Output route disconnected (`ACTION_AUDIO_BECOMING_NOISY`, headphones/Bluetooth unplugged) — never auto-resume.
    DeviceDisconnected,
    /// App backgrounded without background-playback permission — never auto-resume.
    BackgroundStop,
    /// App backgrounded with active background-playback service — keep backing running, stop foreground-only sources.
    BackgroundKeep,
}

#[cfg(any(target_os = "android", test))]
impl InterruptionKind {
    pub(crate) fn from_android_event(kind: &str) -> Option<Self> {
        match kind {
            "focus-transient" => Some(Self::TransientFocusLoss),
            "focus-permanent" | "interrupted" => Some(Self::PermanentFocusLoss),
            "device-disconnected" => Some(Self::DeviceDisconnected),
            "background" => Some(Self::BackgroundStop),
            "background-keep" => Some(Self::BackgroundKeep),
            _ => None,
        }
    }

    pub(crate) fn event_reason(self) -> &'static str {
        match self {
            Self::TransientFocusLoss => "focus-transient",
            Self::PermanentFocusLoss => "focus-permanent",
            Self::DeviceDisconnected => "device-disconnected",
            Self::BackgroundStop => "background",
            Self::BackgroundKeep => "background-keep",
        }
    }

    pub(crate) fn keeps_backing(self) -> bool {
        matches!(self, Self::BackgroundKeep)
    }
}

#[cfg(any(target_os = "android", test))]
#[derive(Debug, Clone, PartialEq)]
pub(crate) struct AndroidInterruptionOutcome {
    pub(crate) position: Option<f64>,
    pub(crate) keep_backing: bool,
    pub(crate) reason: &'static str,
    pub(crate) resumable: bool,
    pub(crate) metro_status: MetronomeStatus,
}

#[cfg(any(target_os = "android", test))]
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct AndroidAudioResumed {
    pub(crate) score_id: String,
    pub(crate) generation: u32,
    pub(crate) position: f64,
}

#[cfg(any(target_os = "android", test))]
#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) struct ResumeCandidate {
    pub(super) score_id: String,
    pub(super) owner: String,
    pub(super) generation: u32,
}

#[derive(Default)]
pub(super) struct Backing {
    pub(super) activation_seq: u64,
    pub(super) native_activation_epoch: u64,
    pub(super) deleted_score_ids: VecDeque<String>,
    pub(super) backing_generation: PlaybackGeneration,
    pub(super) backing_owner: Option<String>,
    pub(super) tab_generation: PlaybackGeneration,
    pub(super) score_id: Option<String>,
    pub(super) audio: Option<Arc<PathBuf>>,
    pub(super) track: Option<Arc<Track>>,
    pub(super) playback: Option<Arc<Playback>>,
    pub(super) backing_playback_generation: u32,
    #[cfg(any(target_os = "android", test))]
    pub(super) interruption_resume: Option<ResumeCandidate>,
    pub(super) guide_cache: Arc<Mutex<Vec<CachedGuide>>>,
    pub(super) tab_preview_cache: Arc<TabPreviewCache>,
    pub(super) pending_guide: Option<PendingLazyGuide>,
    pub(super) tab_preview: Option<TabPreview>,
    pub(super) metronome: Option<Metronome>,
    pub(super) metro_prefs: MeterPreferences,
    pub(super) metro_from_tray: bool,
    pub(super) metro_preset_by_tray: bool,
    pub(super) tone_studio_host_epoch: u64,
    pub(super) tone_studio_stopper: Option<(u64, Arc<dyn Fn() + Send + Sync>)>,
}

impl Backing {
    pub(super) fn metro_status(&self) -> MetronomeStatus {
        let MeterPreferences { bpm, beats, volume } = self.metro_prefs;
        MetronomeStatus {
            bpm,
            beats,
            volume,
            playing: self.metronome.is_some(),
            tray_preset: self.metro_preset_by_tray,
        }
    }

    pub(super) fn has_active_backing(&self) -> bool {
        self.playback
            .as_ref()
            .is_some_and(|playback| !playback.finished())
    }

    pub(super) fn has_active_tab_preview(&self) -> bool {
        self.tab_preview
            .as_ref()
            .is_some_and(|preview| !preview.playback.finished())
    }

    pub(super) fn ensure_score(&self, score_id: &str) -> Result<(), String> {
        if self.score_id.as_deref() == Some(score_id) {
            Ok(())
        } else {
            Err(PLAYBACK_CANCELLED.into())
        }
    }

    pub(super) fn stop_tab_preview(&mut self) {
        self.tab_generation.advance();
        self.tab_preview = None;
    }

    pub(super) fn stop_tone_studio(&mut self) {
        // Always bump epoch so any cold-start Tone Studio render already in flight off-lock
        // detects host preemption and aborts before stopping this newer audio source.
        self.tone_studio_host_epoch = self.tone_studio_host_epoch.wrapping_add(1);
        if let Some((_, stopper)) = self.tone_studio_stopper.take() {
            stopper();
        }
    }

    pub(super) fn clear_interruption_resume(&mut self) {
        #[cfg(any(target_os = "android", test))]
        {
            self.interruption_resume = None;
        }
    }

    pub(super) fn stop_backing_unconditional(&mut self) {
        self.backing_generation.advance();
        self.backing_owner = None;
        self.playback = None;
        self.pending_guide = None;
        self.clear_interruption_resume();
    }

    /// Stop standalone/tray metronome if running and return the updated status when changed.
    pub(super) fn stop_standalone_metronome(&mut self) -> Option<MetronomeStatus> {
        let was_playing = self.metronome.take().is_some();
        self.metro_from_tray = false;
        was_playing.then(|| self.metro_status())
    }

    pub(super) fn ensure_backing_owner(&self, score_id: &str, owner: &str) -> Result<(), String> {
        self.ensure_score(score_id)?;
        if self.backing_owner.as_deref() == Some(owner) {
            Ok(())
        } else {
            Err(PLAYBACK_CANCELLED.into())
        }
    }

    pub(super) fn claim_backing(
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
        self.clear_interruption_resume();
        Ok(self.backing_generation.advance())
    }

    pub(super) fn stop_backing_if_owner(&mut self, score_id: &str, owner: &str) {
        if self.ensure_backing_owner(score_id, owner).is_ok() {
            self.stop_backing_unconditional();
        }
    }

    /// Coexistence policy when Backing commits:
    /// - Stops standalone/tray metronome (in-stream synced click takes over).
    /// - Stops any running tab preview.
    /// - Replaces any prior backing stream & pending lazy guide.
    pub(super) fn commit_backing(
        &mut self,
        generation: u32,
        playback: Playback,
        track: Arc<Track>,
        pending_guide: Option<PendingLazyGuide>,
        paused: bool,
    ) -> Result<Option<MetronomeStatus>, String> {
        self.backing_generation.check(generation)?;
        let stopped_metro = self.stop_standalone_metronome();
        self.stop_tab_preview();
        self.stop_tone_studio();
        self.playback = None;
        self.pending_guide = pending_guide;
        if !paused {
            playback.set_paused(false);
        }
        self.playback = Some(Arc::new(playback));
        self.backing_playback_generation = generation;
        self.clear_interruption_resume();
        self.track = Some(track);
        Ok(stopped_metro)
    }

    /// Coexistence policy when Tab Preview commits:
    /// - Stops any active backing stream so two transport clocks never overlap.
    /// - Stops standalone/tray metronome so count-in/tab click never double-clicks.
    /// - Installs the new tab preview.
    pub(super) fn commit_tab_preview(
        &mut self,
        generation: u32,
        preview: TabPreview,
    ) -> Result<Option<MetronomeStatus>, String> {
        self.tab_generation.check(generation)?;
        self.stop_backing_unconditional();
        self.stop_tone_studio();
        let stopped_metro = self.stop_standalone_metronome();
        preview.playback.set_paused(false);
        self.tab_preview = Some(preview);
        Ok(stopped_metro)
    }

    /// Coexistence policy when Standalone or Tray Metronome starts:
    /// - Refuses while backing is active/paused (user should use backing's synced click).
    /// - Stops any active tab preview so two independent metronome clocks never clash.
    /// - Allows short guitar chord/theory audition (`AuditionSlot`) to mix on top.
    pub(super) fn ensure_metronome_may_start(&mut self, error_msg: &'static str) -> Result<(), String> {
        if self.has_active_backing() {
            return Err(error_msg.into());
        }
        self.stop_tab_preview();
        self.stop_tone_studio();
        Ok(())
    }

    #[cfg(any(target_os = "android", test))]
    fn candidate_matches_current(&self, candidate: &ResumeCandidate) -> bool {
        self.score_id.as_deref() == Some(candidate.score_id.as_str())
            && self.backing_owner.as_deref() == Some(candidate.owner.as_str())
            && self.backing_playback_generation == candidate.generation
            && self.backing_generation.check(candidate.generation).is_ok()
    }

    /// Explicit lifecycle & interruption state transition:
    /// - Always stops foreground-only tab preview.
    /// - `BackgroundKeep`: keeps active backing running; does not arm resume.
    /// - `TransientFocusLoss`: pauses active (non-user-paused, non-finished) backing
    ///   without advancing `backing_generation`, and arms `interruption_resume` for the
    ///   exact `(score_id, owner, generation)`. Duplicate transient loss events while
    ///   already transiently paused preserve the armed candidate; if backing was
    ///   user-paused or stopped, `interruption_resume` remains `None` so it will never
    ///   auto-resume.
    /// - `PermanentFocusLoss` / `DeviceDisconnected` / `BackgroundStop`: advances
    ///   `backing_generation`, pauses backing, clears `interruption_resume` so auto-resume
    ///   is strictly forbidden (especially after headphone unplug or permanent focus loss).
    #[cfg(any(target_os = "android", test))]
    pub(super) fn apply_interruption(&mut self, kind: InterruptionKind) -> Option<f64> {
        self.stop_tab_preview();
        self.stop_tone_studio();
        match kind {
            InterruptionKind::BackgroundKeep => None,
            InterruptionKind::TransientFocusLoss => {
                let Some(player) = self.playback.as_ref() else {
                    self.interruption_resume = None;
                    return None;
                };
                if player.finished() {
                    self.interruption_resume = None;
                    return Some(player.position());
                }
                if player.is_paused() {
                    // Duplicate transient loss (e.g. duck followed by call) must preserve an
                    // already-armed candidate for the same active playback; a user-initiated
                    // pause has `interruption_resume == None` and stays non-resumable.
                    let keep_armed = self
                        .interruption_resume
                        .as_ref()
                        .is_some_and(|candidate| self.candidate_matches_current(candidate));
                    if !keep_armed {
                        self.interruption_resume = None;
                    }
                    return Some(player.position());
                }
                player.set_paused(true);
                if let (Some(score_id), Some(owner)) =
                    (self.score_id.clone(), self.backing_owner.clone())
                {
                    self.interruption_resume = Some(ResumeCandidate {
                        score_id,
                        owner,
                        generation: self.backing_playback_generation,
                    });
                } else {
                    self.interruption_resume = None;
                }
                Some(player.position())
            }
            InterruptionKind::PermanentFocusLoss
            | InterruptionKind::DeviceDisconnected
            | InterruptionKind::BackgroundStop => {
                self.interruption_resume = None;
                self.backing_generation.advance();
                self.playback.as_ref().map(|player| {
                    player.set_paused(true);
                    player.position()
                })
            }
        }
    }

    /// Resumes playback ONLY when it was paused by a transient system interruption
    /// AND still belongs to the exact same `(score_id, owner, generation)` without
    /// any intervening user pause, stop, song switch, or permanent/noisy interruption.
    #[cfg(any(target_os = "android", test))]
    pub(super) fn resume_after_interruption(
        &mut self,
        score_id: &str,
        generation: u32,
    ) -> bool {
        let Some(candidate) = self.interruption_resume.take() else {
            return false;
        };
        let matches_current = candidate.score_id == score_id
            && candidate.generation == generation
            && self.candidate_matches_current(&candidate);
        if !matches_current {
            return false;
        }
        let Some(player) = self.playback.as_ref() else {
            return false;
        };
        if player.finished() {
            return false;
        }
        player.set_paused(false);
        true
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
        self.deleted_score_ids
            .iter()
            .any(|existing| existing == score_id)
    }

    pub(super) fn reset_for(&mut self, score_id: Option<String>, audio: Option<PathBuf>) {
        self.reset_for_with_cache(score_id, audio, false, false);
    }

    pub(super) fn reset_for_with_cache(
        &mut self,
        score_id: Option<String>,
        audio: Option<PathBuf>,
        clear_guide_cache: bool,
        clear_tab_preview_cache: bool,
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
        let tone_studio_host_epoch = self.tone_studio_host_epoch;
        let tone_studio_stopper = self.tone_studio_stopper.take();
        let keep_cache = !clear_guide_cache && score_id.is_some() && self.score_id == score_id;
        let guide_cache = if keep_cache {
            Arc::clone(&self.guide_cache)
        } else {
            Arc::default()
        };
        if clear_tab_preview_cache {
            self.tab_preview_cache.clear();
        }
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
            tone_studio_host_epoch,
            tone_studio_stopper,
            ..Backing::default()
        };
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ActiveScoreSnapshot {
    pub score_id: Option<String>,
    pub activation_seq: u64,
    pub native_epoch: u64,
}

#[cfg(test)]
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct AudioResourceSnapshot {
    pub has_score: bool,
    pub has_track: bool,
    pub has_backing_playback: bool,
    pub has_tab_preview: bool,
    pub has_metronome: bool,
    pub has_audition: bool,
    pub has_pending_guide: bool,
    pub guide_cache_entries: usize,
    pub tab_preview_cache_entries: usize,
    pub tab_preview_cache_bytes: usize,
    pub has_open_device: bool,
}

#[tauri::command]
pub fn active_playback_score(
    state: State<'_, BackingState>,
) -> Result<ActiveScoreSnapshot, String> {
    state.active_score_snapshot()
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

pub(crate) fn guitar_tone(tone: &str) -> Result<GuitarTone, String> {
    match tone {
        "steel" => Ok(GuitarTone::Steel),
        "nylon" => Ok(GuitarTone::Nylon),
        "electric" => Ok(GuitarTone::Electric),
        "overdrive" => Ok(GuitarTone::Overdrive),
        other => Err(format!("不支持的吉他音色：{other}")),
    }
}

pub(crate) fn validate_tone_key(tone: &str) -> Result<String, String> {
    if matches!(tone, "steel" | "nylon" | "electric" | "overdrive")
        || stringnote_audio::tone_key_exists(tone)
    {
        return Ok(tone.to_string());
    }
    if let Some(slot) = tone.strip_prefix("usr-slot-").or_else(|| tone.strip_prefix("usr-legacy-"))
        && matches!(slot, "steel" | "nylon" | "electric" | "overdrive")
    {
        return Ok(slot.to_string());
    }
    if let Some(rest) = tone.strip_prefix("usr-")
        && !rest.is_empty()
        && tone.len() <= 80
        && rest.bytes().all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_'))
    {
        return Ok("steel".to_string());
    }
    Err(format!("不支持的吉他音色：{tone}"))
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
            self.clear_audition()?;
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
            if backing.score_id.as_deref() == Some(score_id) && !backing.is_deleted_score(score_id)
            {
                backing.reset_for_with_cache(Some(score_id.to_string()), audio, true, false);
                true
            } else {
                false
            }
        };
        if refreshed {
            self.clear_audition()?;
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
            backing.stop_tone_studio();
            backing.reset_for_with_cache(None, None, true, true);
        }
        self.clear_audition()?;
        let _ = self.release_idle_device();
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
        self.clear_audition()?;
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
            self.clear_audition()?;
        }
        Ok(cleared)
    }

    pub(crate) fn clear_audition(&self) -> Result<(), String> {
        self.2.lock().map_err(|error| error.to_string())?.clear();
        Ok(())
    }

    pub(crate) fn tone_studio_host_epoch(&self) -> u64 {
        self.0
            .lock()
            .map(|b| b.tone_studio_host_epoch)
            .unwrap_or(0)
    }

    pub(crate) fn prepare_for_tone_studio(
        &self,
        expected_host_epoch: u64,
        stopper_gen: u64,
        stopper: Arc<dyn Fn() + Send + Sync>,
        is_current: impl FnOnce() -> bool,
    ) -> Result<(bool, Option<MetronomeStatus>), String> {
        let stopped_metro = {
            let mut backing = self.0.lock().map_err(|error| error.to_string())?;
            if backing.tone_studio_host_epoch != expected_host_epoch || !is_current() {
                return Ok((false, None));
            }
            backing.stop_backing_unconditional();
            backing.stop_tab_preview();
            let stopped_metro = backing.stop_standalone_metronome();
            backing.tone_studio_stopper = Some((stopper_gen, stopper));
            stopped_metro
        };
        self.clear_audition()?;
        Ok((true, stopped_metro))
    }

    pub(crate) fn clear_tone_studio_stopper(&self, max_gen: Option<u64>) {
        if let Ok(mut backing) = self.0.lock() {
            let should_clear = match (&backing.tone_studio_stopper, max_gen) {
                (Some((cur_gen, _)), Some(limit)) => *cur_gen <= limit,
                (Some(_), None) => true,
                (None, _) => false,
            };
            if should_clear {
                backing.tone_studio_stopper = None;
            }
        }
    }

    #[allow(clippy::too_many_arguments)]
    pub(crate) fn start_live_tone_session(
        &self,
        dry_a: Arc<[f32]>,
        dsp_a: stringnote_audio::ToneDspProcessor,
        gain_a: f32,
        dry_b: Arc<[f32]>,
        dsp_b: stringnote_audio::ToneDspProcessor,
        gain_b: f32,
        dry_bypass_gain: f32,
    ) -> Result<stringnote_audio::LiveToneSession, String> {
        stringnote_audio::LiveToneSession::start(
            &self.1,
            dry_a,
            dsp_a,
            gain_a,
            dry_b,
            dsp_b,
            gain_b,
            dry_bypass_gain,
            Arc::clone(&self.3),
        )
    }

    /// Release the underlying OS mixer sink only when every audio source is idle.
    pub fn release_idle_device(&self) -> Result<bool, String> {
        let backing = self.0.lock().map_err(|error| error.to_string())?;
        let audition = self.2.lock().map_err(|error| error.to_string())?;
        let any_active = backing.playback.is_some()
            || backing.has_active_tab_preview()
            || backing.metronome.is_some()
            || backing.tone_studio_stopper.is_some()
            || audition.is_active();
        if any_active {
            return Ok(false);
        }
        drop(audition);
        drop(backing);
        self.1.release_device();
        Ok(true)
    }

    #[cfg(test)]
    pub(crate) fn claim_backing_for_test(
        &self,
        score_id: &str,
        owner: &str,
        expected_generation: Option<u32>,
    ) -> Result<u32, String> {
        self.0
            .lock()
            .unwrap()
            .claim_backing(score_id, owner, expected_generation)
    }

    #[cfg(test)]
    pub(crate) fn resource_snapshot(&self) -> AudioResourceSnapshot {
        let backing = self.0.lock().unwrap();
        let audition = self.2.lock().unwrap();
        let guide_cache_entries = backing
            .guide_cache
            .lock()
            .map(|entries| entries.len())
            .unwrap_or(0);
        let (tab_preview_cache_entries, tab_preview_cache_bytes) =
            backing.tab_preview_cache.stats();
        AudioResourceSnapshot {
            has_score: backing.score_id.is_some(),
            has_track: backing.track.is_some(),
            has_backing_playback: backing.playback.is_some(),
            has_tab_preview: backing.tab_preview.is_some(),
            has_metronome: backing.metronome.is_some(),
            has_audition: audition.is_active(),
            has_pending_guide: backing.pending_guide.is_some(),
            guide_cache_entries,
            tab_preview_cache_entries,
            tab_preview_cache_bytes,
            has_open_device: self.1.has_open_device(),
        }
    }

    #[cfg(target_os = "android")]
    pub(crate) fn backing_finished(&self) -> Option<bool> {
        self.0
            .lock()
            .ok()?
            .playback
            .as_deref()
            .map(Playback::finished)
    }

    #[cfg(any(target_os = "android", test))]
    pub(crate) fn handle_android_interruption(
        &self,
        kind: InterruptionKind,
    ) -> Result<AndroidInterruptionOutcome, String> {
        let (position, resumable, metro_status) = {
            let mut state = self.0.lock().map_err(|error| error.to_string())?;
            let position = state.apply_interruption(kind);
            state.metronome = None;
            state.metro_from_tray = false;
            (position, state.interruption_resume.is_some(), state.metro_status())
        };
        self.clear_audition()?;
        if !kind.keeps_backing() && !resumable {
            let _ = self.release_idle_device();
        }
        Ok(AndroidInterruptionOutcome {
            position,
            keep_backing: kind.keeps_backing(),
            reason: kind.event_reason(),
            resumable,
            metro_status,
        })
    }

    #[cfg(any(target_os = "android", test))]
    pub(crate) fn handle_android_focus_gain(&self) -> Result<Option<AndroidAudioResumed>, String> {
        let mut state = self.0.lock().map_err(|error| error.to_string())?;
        let Some(candidate) = state.interruption_resume.clone() else {
            return Ok(None);
        };
        if !state.resume_after_interruption(&candidate.score_id, candidate.generation) {
            return Ok(None);
        }
        let position = state
            .playback
            .as_ref()
            .map(|player| player.position())
            .unwrap_or(0.0);
        Ok(Some(AndroidAudioResumed {
            score_id: candidate.score_id,
            generation: candidate.generation,
            position,
        }))
    }

    #[cfg(target_os = "android")]
    pub(crate) fn apply_android_interruption(
        &self,
        app: &AppHandle,
        kind: InterruptionKind,
    ) -> Result<AndroidInterruptionOutcome, String> {
        let outcome = self.handle_android_interruption(kind)?;
        let _ = app.emit("stringnote-metronome-changed", outcome.metro_status);
        Ok(outcome)
    }

    pub(super) fn trigger_guide_if_audition_audible(&self) {
        if f32::from_bits(self.3.load(Ordering::Relaxed)) > 0.0 {
            self.trigger_pending_guide_if_needed();
        }
    }
}
