pub use super::session_gate::StudioSessionKey;
use super::{
    session_gate::SessionGate,
    store::ToneStore,
    templates::{measure_equal_loudness_gain, render_dry_and_ref},
};
pub use super::templates::template_steps;
use crate::backing::{BackingState, metronome::MetronomeStatus};
use std::sync::{Arc, Mutex};
use stringnote_audio::{
    AbMode, LiveToneSession, PreparedDspAssets, PreparedLegacyShaper, Stage1Commit,
    ToneDspProcessor, TonePresetSpec, match_chord_loudness_gain,
};
use stringnote_score::TabPlaybackStep;

struct ActiveStudio {
    session: LiveToneSession,
    steps: Arc<Vec<TabPlaybackStep>>,
    bpm: f64,
    baseline: TonePresetSpec,
    /// 0.55s standard C-major dry reference matching `calibration.rs` so Tone Studio loudness
    /// equals formal playback even when Bar 1 starts with rests (fixes low-volume calibration bug).
    ref_dry_b: Arc<[f32]>,
    custom_sf2_b: bool,
}

#[derive(Default)]
struct StudioInner {
    session_gen: u64,
    dsp_gen: u64,
    asset_gen: u64,
    stage1_gen: u64,
    /// Committed data generations incremented ONLY when `dry_b_cache` or IR/NAM assets are
    /// actually committed, forming the `(params_seq, committed_dry_gen, committed_asset_gen)`
    /// monotonic total order in `LiveToneControl` so concurrent SF2 + EQ never miscalibrate (A1).
    committed_dry_gen: u64,
    committed_asset_gen: u64,
    latest_draft_version: u64,
    latest_asset_version: u64,
    latest_stage1_version: u64,
    latest_draft: Option<TonePresetSpec>,
    gate: SessionGate,
    active: Option<ActiveStudio>,
}

impl StudioInner {
    fn bump_generations_and_take_active(&mut self) -> Option<ActiveStudio> {
        self.session_gen = self.session_gen.wrapping_add(1);
        self.dsp_gen = self.dsp_gen.wrapping_add(1);
        self.asset_gen = self.asset_gen.wrapping_add(1);
        self.stage1_gen = self.stage1_gen.wrapping_add(1);
        self.committed_dry_gen = 0;
        self.committed_asset_gen = 0;
        self.latest_draft_version = 0;
        self.latest_asset_version = 0;
        self.latest_stage1_version = 0;
        self.latest_draft = None;
        self.active.take()
    }
}

/// Manages Tone Studio live audition sessions with monotonic session/render generations so
/// late async tasks can never start audio after close or overwrite a newer preset switch (T06).
#[derive(Clone, Default)]
pub struct ToneStudioState {
    inner: Arc<Mutex<StudioInner>>,
}

pub struct StartStudioLoopParams {
    pub steps: Vec<TabPlaybackStep>,
    pub bpm: f64,
    pub baseline: TonePresetSpec,
    pub draft: TonePresetSpec,
    pub ab_mode: AbMode,
    pub session: Option<StudioSessionKey>,
}

type HostStopCallback = Arc<dyn Fn(Option<StudioSessionKey>) + Send + Sync>;

impl ToneStudioState {
    /// Stops any active session and invalidates every in-flight render without touching `BackingState`.
    /// Safe to call from `BackingState` stop callbacks (strict lock order: `Backing -> StudioInner`).
    pub fn stop_from_host(&self) -> Option<StudioSessionKey> {
        let (owner, old) = self
            .inner
            .lock()
            .ok()
            .map(|mut g| (g.gate.clear_owner(), g.bump_generations_and_take_active()))
            .unwrap_or((None, None));
        if let Some(active) = old {
            active.session.stop();
        }
        owner
    }

    pub fn stop(&self) {
        let _ = self.stop_from_host();
    }

    pub fn stop_and_release_session(
        &self,
        backing: &BackingState,
        session: Option<&StudioSessionKey>,
    ) {
        let (stopped_gen, old) = {
            let Ok(mut guard) = self.inner.lock() else { return };
            if !guard.gate.record_stop_and_should_halt(session) {
                return;
            }
            let prev_gen = guard.session_gen;
            (prev_gen, guard.bump_generations_and_take_active())
        };
        if let Some(active) = old {
            active.session.stop();
        }
        backing.clear_tone_studio_stopper(Some(stopped_gen));
        let _ = backing.release_idle_device();
    }

    #[cfg(test)]
    pub fn start_loop(
        &self,
        backing: &BackingState,
        store: &ToneStore,
        params: StartStudioLoopParams,
    ) -> Result<(), String> {
        self.start_loop_with_host_notify(backing, store, params, None).map(|_| ())
    }

    pub fn start_loop_with_host_notify(
        &self,
        backing: &BackingState,
        store: &ToneStore,
        params: StartStudioLoopParams,
        on_host_stop: Option<HostStopCallback>,
    ) -> Result<(bool, Option<MetronomeStatus>), String> {
        let host_epoch = backing.tone_studio_host_epoch();
        let (my_gen, old_active) = {
            let mut guard = self.inner.lock().map_err(|e| e.to_string())?;
            if !guard.gate.try_claim_start(params.session.as_ref()) {
                return Ok((false, None));
            }
            let old = guard.bump_generations_and_take_active();
            guard.latest_draft = Some(params.draft.clone().sanitized());
            (guard.session_gen, old)
        };
        if let Some(old) = old_active {
            old.session.stop();
        }
        match self.run_start_pipeline(backing, store, params, host_epoch, my_gen, on_host_stop) {
            Ok(outcome) => Ok(outcome),
            Err(err) => {
                self.rollback_failed_start(backing, my_gen);
                Err(err)
            }
        }
    }

    fn rollback_failed_start(&self, backing: &BackingState, my_gen: u64) {
        if let Ok(mut guard) = self.inner.lock()
            && guard.session_gen == my_gen
        {
            guard.gate.clear_owner();
            let _ = guard.bump_generations_and_take_active();
        }
        backing.clear_tone_studio_stopper(Some(my_gen));
        let _ = backing.release_idle_device();
    }

    fn run_start_pipeline(
        &self,
        backing: &BackingState,
        store: &ToneStore,
        params: StartStudioLoopParams,
        host_epoch: u64,
        my_gen: u64,
        on_host_stop: Option<HostStopCallback>,
    ) -> Result<(bool, Option<MetronomeStatus>), String> {
        let StartStudioLoopParams { steps, bpm, baseline, draft, ab_mode, .. } = params;
        let bpm = bpm.clamp(30.0, 240.0);
        let baseline = baseline.sanitized();
        let draft = draft.sanitized();
        let same_stage1 = baseline.category == draft.category
            && baseline.source == draft.source
            && baseline.performance == draft.performance
            && baseline.dsp.legacy_classic == draft.dsp.legacy_classic;
        let same_full = same_stage1 && baseline.dsp == draft.dsp;

        let res_a = store.resolve_preset_audio_uncalibrated(&baseline)?;
        let res_b = if same_full { Arc::clone(&res_a) } else { store.resolve_preset_audio_uncalibrated(&draft)? };
        if !self.is_session_current(my_gen) { return Ok((false, None)); }
        let (dry_a, ref_dry_a) = render_dry_and_ref(&steps, bpm, &res_a)?;
        if !self.is_session_current(my_gen) { return Ok((false, None)); }
        let (dry_b, ref_dry_b) = if same_stage1 {
            (Arc::clone(&dry_a), Arc::clone(&ref_dry_a))
        } else {
            render_dry_and_ref(&steps, bpm, &res_b)?
        };
        if !self.is_session_current(my_gen) { return Ok((false, None)); }

        let gain_a = measure_equal_loudness_gain(&ref_dry_a, &baseline, store, res_a.custom_sf2);
        let gain_b = if same_full { gain_a } else { measure_equal_loudness_gain(&ref_dry_b, &draft, store, res_b.custom_sf2) };
        let dry_bypass_gain = match_chord_loudness_gain(&ref_dry_b);
        let dsp_a = ToneDspProcessor::new(48_000, res_a.category, res_a.custom_sf2, &res_a.dsp, &res_a.dsp_assets, bpm as f32);
        let dsp_b = ToneDspProcessor::new(48_000, res_b.category, res_b.custom_sf2, &res_b.dsp, &res_b.dsp_assets, bpm as f32);
        if !self.is_session_current(my_gen) { return Ok((false, None)); }

        let host_handle = self.clone();
        let (prepared, stopped_metro) = backing.prepare_for_tone_studio(
            host_epoch,
            my_gen,
            Arc::new(move || {
                let stopped = host_handle.stop_from_host();
                if let Some(cb) = &on_host_stop { cb(stopped); }
            }),
            || self.is_session_current(my_gen),
        )?;
        if !prepared {
            self.rollback_failed_start(backing, my_gen);
            return Ok((false, None));
        }

        let live = backing.start_live_tone_session(
            Arc::clone(&dry_a), dsp_a, gain_a, Arc::clone(&dry_b), dsp_b, gain_b, dry_bypass_gain,
        )?;
        live.control.set_ab_mode(ab_mode);

        let mut guard = self.inner.lock().map_err(|e| e.to_string())?;
        if guard.session_gen != my_gen {
            drop(guard);
            live.stop();
            backing.clear_tone_studio_stopper(Some(my_gen));
            let _ = backing.release_idle_device();
            return Ok((false, stopped_metro));
        }
        guard.active = Some(ActiveStudio {
            session: live, steps: Arc::new(steps), bpm, baseline, ref_dry_b, custom_sf2_b: res_b.custom_sf2,
        });
        Ok((true, stopped_metro))
    }

    pub fn update_dsp_live(
        &self,
        store: &ToneStore,
        draft: TonePresetSpec,
        assets_changed: bool,
        draft_version: Option<u64>,
        session: Option<&StudioSessionKey>,
    ) -> Result<(), String> {
        self.update_dsp_live_with_hooks(store, draft, assets_changed, draft_version, session, || {}, || {})
    }

    #[allow(clippy::too_many_arguments)]
    pub(crate) fn update_dsp_live_with_hooks(
        &self,
        store: &ToneStore,
        draft: TonePresetSpec,
        assets_changed: bool,
        draft_version: Option<u64>,
        session: Option<&StudioSessionKey>,
        before_recheck: impl FnOnce(),
        before_audio_commit: impl FnOnce(),
    ) -> Result<(), String> {
        let draft = draft.sanitized();
        let (my_session, my_dsp, my_dry_gen, my_asset_gen, my_version, is_newest_params, control, dry_b, bpm, custom_sf2) = {
            let mut guard = self.inner.lock().map_err(|e| e.to_string())?;
            if guard.active.is_none() || !guard.gate.matches_exact_owner(session) {
                return Ok(());
            }
            let effective_ver = draft_version.unwrap_or_else(|| guard.latest_draft_version + 1);
            let is_newest_params = effective_ver >= guard.latest_draft_version;
            if (!assets_changed && !is_newest_params) || (assets_changed && effective_ver < guard.latest_asset_version) {
                return Ok(());
            }
            if is_newest_params {
                guard.latest_draft_version = effective_ver;
                guard.dsp_gen = guard.dsp_gen.wrapping_add(1);
                guard.latest_draft = Some(draft.clone());
            }
            let my_asset_gen = if assets_changed {
                guard.latest_asset_version = effective_ver;
                guard.asset_gen = guard.asset_gen.wrapping_add(1);
                Some(guard.asset_gen)
            } else {
                None
            };
            let active = guard.active.as_ref().unwrap();
            (
                guard.session_gen,
                guard.dsp_gen,
                guard.committed_dry_gen,
                my_asset_gen,
                effective_ver,
                is_newest_params,
                active.session.control.clone(),
                Arc::clone(&active.ref_dry_b),
                active.bpm as f32,
                active.custom_sf2_b,
            )
        };
        let prepared = assets_changed.then(|| {
            let assets = store.resolve_dsp_assets(&draft.dsp);
            PreparedDspAssets::build(&draft.dsp, &assets)
        });
        let mut gain_b = is_newest_params
            .then(|| measure_equal_loudness_gain(&dry_b, &draft, store, custom_sf2));
        before_recheck();

        let (c_dry_gen, c_asset_gen, params_current, latest_info) = {
            let mut guard = self.inner.lock().map_err(|e| e.to_string())?;
            if guard.session_gen != my_session || guard.active.is_none() {
                return Ok(());
            }
            let params_current =
                is_newest_params && guard.dsp_gen == my_dsp && guard.latest_draft_version == my_version;
            if let Some(a_gen) = my_asset_gen {
                if guard.asset_gen != a_gen { return Ok(()); }
                guard.committed_asset_gen = guard.committed_asset_gen.wrapping_add(1);
            } else if !params_current {
                return Ok(());
            }
            let c_dry_gen = guard.committed_dry_gen;
            let c_asset_gen = guard.committed_asset_gen;
            let active = guard.active.as_ref().unwrap();
            let dry_changed = c_dry_gen != my_dry_gen;
            let latest_info = if !params_current || dry_changed {
                let target_ver = if params_current { my_version } else { guard.latest_draft_version };
                let target_draft = if params_current {
                    Some(draft.clone())
                } else {
                    guard.latest_draft.clone()
                };
                Some((target_ver, target_draft, Arc::clone(&active.ref_dry_b), active.custom_sf2_b))
            } else {
                None
            };
            (c_dry_gen, c_asset_gen, params_current, latest_info)
        };

        if let Some((target_ver, target_draft, cur_dry, cur_custom)) = latest_info {
            let recal = target_draft.map(|latest| {
                let g = measure_equal_loudness_gain(&cur_dry, &latest, store, cur_custom);
                ((target_ver, c_dry_gen, c_asset_gen), latest.dsp, bpm, g)
            });
            before_audio_commit();
            if let (Some(prepared), Some(a_gen)) = (prepared, my_asset_gen) {
                control.update_assets_only_b_keyed(prepared, a_gen, recal);
            } else if let Some((key, dsp, bpm, g)) = recal {
                control.update_dsp_b_keyed(dsp, bpm, g, Some(key));
            }
        } else {
            let key = (my_version, c_dry_gen, c_asset_gen);
            let g = gain_b.take().unwrap_or(1.0);
            before_audio_commit();
            if let (Some(prepared), Some(a_gen)) = (prepared, my_asset_gen) {
                control.update_prepared_assets_b_keyed(draft.dsp, prepared, bpm, g, Some(key), Some(a_gen));
            } else if params_current {
                control.update_dsp_b_keyed(draft.dsp, bpm, g, Some(key));
            }
        }
        Ok(())
    }

    pub fn update_stage1_live(
        &self,
        store: &ToneStore,
        draft: TonePresetSpec,
        draft_version: Option<u64>,
        session: Option<&StudioSessionKey>,
    ) -> Result<(), String> {
        self.update_stage1_live_with_hook(store, draft, draft_version, session, || {})
    }

    pub(crate) fn update_stage1_live_with_hook(
        &self,
        store: &ToneStore,
        draft: TonePresetSpec,
        draft_version: Option<u64>,
        session: Option<&StudioSessionKey>,
        after_start_lock: impl FnOnce(),
    ) -> Result<(), String> {
        let draft = draft.sanitized();
        let (my_session, my_stage1, my_dsp, my_asset_gen, my_version, is_newest_params, control, steps, bpm) = {
            let mut guard = self.inner.lock().map_err(|e| e.to_string())?;
            if guard.active.is_none() || !guard.gate.matches_exact_owner(session) {
                return Ok(());
            }
            let effective_ver = draft_version
                .unwrap_or_else(|| guard.latest_draft_version.max(guard.latest_stage1_version) + 1);
            if effective_ver < guard.latest_stage1_version {
                return Ok(());
            }
            guard.latest_stage1_version = effective_ver;
            guard.stage1_gen = guard.stage1_gen.wrapping_add(1);
            let is_newest_params = effective_ver >= guard.latest_draft_version;
            if is_newest_params {
                guard.latest_draft_version = effective_ver;
                guard.dsp_gen = guard.dsp_gen.wrapping_add(1);
                guard.latest_draft = Some(draft.clone());
            }
            let my_asset_gen = if effective_ver >= guard.latest_asset_version {
                guard.latest_asset_version = effective_ver;
                guard.asset_gen = guard.asset_gen.wrapping_add(1);
                Some(guard.asset_gen)
            } else {
                None
            };
            let active = guard.active.as_ref().unwrap();
            (
                guard.session_gen,
                guard.stage1_gen,
                guard.dsp_gen,
                my_asset_gen,
                effective_ver,
                is_newest_params,
                active.session.control.clone(),
                Arc::clone(&active.steps),
                active.bpm,
            )
        };
        after_start_lock();

        let res_b = store.resolve_preset_audio_uncalibrated(&draft)?;
        if !self.is_stage1_current(my_session, my_stage1) { return Ok(()); }
        let (dry_b, ref_dry_b) = render_dry_and_ref(&steps, bpm, &res_b)?;
        let dry_bypass_gain = match_chord_loudness_gain(&ref_dry_b);
        let source_dsp = PreparedLegacyShaper::new(48_000, res_b.category, res_b.custom_sf2);
        let prepared = my_asset_gen.map(|_| PreparedDspAssets::build(&draft.dsp, &res_b.dsp_assets));

        // Commit point (A1): increment `committed_dry_gen` ONLY when `ref_dry_b` is actually replaced!
        let (c_dry_gen, c_asset_gen, apply_assets, target_ver, target_draft) = {
            let mut guard = self.inner.lock().map_err(|e| e.to_string())?;
            if guard.session_gen != my_session || guard.stage1_gen != my_stage1 || guard.active.is_none() { return Ok(()); }
            let apply_dsp = is_newest_params && guard.dsp_gen == my_dsp && guard.latest_draft_version == my_version;
            let apply_assets = my_asset_gen.is_some_and(|g| guard.asset_gen == g);
            guard.committed_dry_gen = guard.committed_dry_gen.wrapping_add(1);
            if apply_assets { guard.committed_asset_gen = guard.committed_asset_gen.wrapping_add(1); }
            let (c_dry_gen, c_asset_gen) = (guard.committed_dry_gen, guard.committed_asset_gen);
            let (target_ver, target_draft) = if apply_dsp { (my_version, draft) } else {
                (guard.latest_draft_version, guard.latest_draft.clone().unwrap_or(draft))
            };
            let active = guard.active.as_mut().unwrap();
            active.ref_dry_b = Arc::clone(&ref_dry_b);
            active.custom_sf2_b = res_b.custom_sf2;
            (c_dry_gen, c_asset_gen, apply_assets, target_ver, target_draft)
        };

        let final_gain = measure_equal_loudness_gain(&ref_dry_b, &target_draft, store, res_b.custom_sf2);
        let assets = apply_assets.then(|| prepared.zip(my_asset_gen).map(|(p, g)| (g, p))).flatten();
        control.commit_stage1_b(Stage1Commit {
            dry_gen: c_dry_gen, dry_pcm: dry_b, dry_bypass_gain: Some(dry_bypass_gain),
            source_dsp: Some(source_dsp), assets,
            params: Some(((target_ver, c_dry_gen, c_asset_gen), target_draft.dsp, bpm as f32, final_gain)),
        });
        Ok(())
    }

    pub fn set_ab_mode(&self, mode: AbMode, session: Option<&StudioSessionKey>) -> Result<bool, String> {
        let Ok(guard) = self.inner.lock() else { return Ok(false) };
        if guard.gate.matches_exact_owner(session) && let Some(active) = guard.active.as_ref() {
            active.session.control.set_ab_mode(mode);
            return Ok(true);
        }
        Ok(false)
    }

    pub fn set_paused(&self, paused: bool, session: Option<&StudioSessionKey>) -> Result<bool, String> {
        let Ok(guard) = self.inner.lock() else { return Ok(false) };
        if guard.gate.matches_exact_owner(session) && let Some(active) = guard.active.as_ref() {
            active.session.set_paused(paused);
            return Ok(true);
        }
        Ok(false)
    }

    fn is_session_current(&self, expected: u64) -> bool {
        self.inner.lock().map(|g| g.session_gen == expected).unwrap_or(false)
    }

    fn is_stage1_current(&self, expected_session: u64, expected_stage1: u64) -> bool {
        self.inner.lock().map(|g| g.session_gen == expected_session && g.stage1_gen == expected_stage1).unwrap_or(false)
    }

    #[cfg(test)]
    pub(crate) fn is_active(&self) -> bool { self.inner.lock().map(|g| g.active.is_some()).unwrap_or(false) }

    #[cfg(test)]
    pub(crate) fn active_session(&self) -> Option<StudioSessionKey> { self.inner.lock().ok().and_then(|g| g.gate.owner().cloned()) }

    #[allow(dead_code)]
    pub fn has_baseline(&self) -> bool { self.inner.lock().ok().and_then(|g| g.active.as_ref().map(|a| !a.baseline.id.is_empty())).unwrap_or(false) }
}
