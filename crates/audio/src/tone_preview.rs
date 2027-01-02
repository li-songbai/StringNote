use crate::{
    AudioOutput,
    dsp::{
        LiveDspParams, PreparedDspAssets, PreparedLegacyShaper, ToneDspAssets, ToneDspConfig,
        ToneDspProcessor,
    },
    soundfont::{SAMPLE_RATE, soft_limit},
};
use rodio::{Player, Source, source::SeekError};
use serde::{Deserialize, Serialize};
use std::{
    io,
    num::{NonZeroU16, NonZeroU32},
    sync::{Arc, Mutex, atomic::{AtomicU32, Ordering}},
    time::Duration,
};

const LIVE_BLOCK_FRAMES: usize = 256; // ~5.3 ms @ 48 kHz for instant knob response
const CROSSFADE_FRAMES: usize = 480; // 10 ms smooth crossfade on A/B or asset swap
const RETIRED_SLOTS: usize = 8;

/// Lexicographical freshness key: `(draft_params_seq, committed_dry_gen, committed_asset_gen)`.
/// Ensures a gain calibrated on older dry PCM `(v, 0, a)` can NEVER overwrite a newer calibration
/// `(v, 1, a)` under arbitrary multi-threaded preemption (A1).
pub type ParamsVersionKey = (u64, u64, u64);

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum AbMode {
    BaselineA,
    #[default]
    DraftB,
    DryBypass,
}

/// Single-lock atomic Stage 1 commit bundle swapping dry PCM, dry bypass gain, source-dependent
/// `LegacyToneShaper`, optional IR/NAM assets, and matching calibrated DSP parameters together.
pub struct Stage1Commit {
    pub dry_gen: u64,
    pub dry_pcm: Arc<[f32]>,
    pub dry_bypass_gain: Option<f32>,
    pub source_dsp: Option<PreparedLegacyShaper>,
    pub assets: Option<(u64, PreparedDspAssets)>,
    pub params: Option<(ParamsVersionKey, ToneDspConfig, f32, f32)>,
}

fn stash_retired<T, const N: usize>(slots: &mut [Option<T>; N], item: T) -> Option<T> {
    for slot in slots.iter_mut() {
        if slot.is_none() {
            *slot = Some(item);
            return None;
        }
    }
    Some(item)
}

fn drain_retired<T, const N: usize>(slots: &mut [Option<T>; N]) -> [Option<T>; N] {
    std::array::from_fn(|i| slots[i].take())
}

type RetiredBatch = (
    [Option<PreparedDspAssets>; RETIRED_SLOTS],
    [Option<Arc<[f32]>>; RETIRED_SLOTS],
    [Option<PreparedLegacyShaper>; RETIRED_SLOTS],
);

struct Stage1Swap {
    dry_gen: u64,
    dry_pcm: Arc<[f32]>,
    dry_bypass_gain: Option<f32>,
    source_dsp: Option<PreparedLegacyShaper>,
}

struct LiveControlState {
    ab_mode: AbMode,
    next_params_key: ParamsVersionKey,
    next_assets_seq: u64,
    next_dry_gen: u64,
    pending_params_b: Option<(ParamsVersionKey, LiveDspParams, f32, f32)>,
    pending_assets_b: Option<(u64, PreparedDspAssets)>,
    pending_dry_b: Option<Stage1Swap>,
    retired_assets: [Option<PreparedDspAssets>; RETIRED_SLOTS],
    retired_dry: [Option<Arc<[f32]>>; RETIRED_SLOTS],
    retired_shapers: [Option<PreparedLegacyShaper>; RETIRED_SLOTS],
}

impl LiveControlState {
    fn drain_all_retired(&mut self) -> RetiredBatch {
        (
            drain_retired(&mut self.retired_assets),
            drain_retired(&mut self.retired_dry),
            drain_retired(&mut self.retired_shapers),
        )
    }

    fn apply_params(
        &mut self,
        explicit_key: Option<ParamsVersionKey>,
        params: LiveDspParams,
        bpm: f32,
        gain_b: f32,
    ) -> bool {
        let key = match explicit_key {
            Some(k) if k < self.next_params_key => return false,
            Some(k) => { self.next_params_key = k; k }
            None => {
                self.next_params_key.0 = self.next_params_key.0.wrapping_add(1);
                self.next_params_key
            }
        };
        self.pending_params_b = Some((key, params, bpm, gain_b));
        true
    }

    fn apply_assets(
        &mut self,
        assets_seq: Option<u64>,
        prepared: PreparedDspAssets,
    ) -> (bool, Option<PreparedDspAssets>) {
        let a_seq = match assets_seq {
            Some(v) if v < self.next_assets_seq => return (false, Some(prepared)),
            Some(v) => { self.next_assets_seq = v; v }
            None => {
                self.next_assets_seq = self.next_assets_seq.wrapping_add(1);
                self.next_assets_seq
            }
        };
        (true, self.pending_assets_b.replace((a_seq, prepared)).map(|(_, p)| p))
    }
}

#[derive(Clone)]
pub struct LiveToneControl {
    state: Arc<Mutex<LiveControlState>>,
}

impl LiveToneControl {
    /// Drops any retired DSP assets, shapers, or dry buffers on the caller thread (outside locks).
    pub fn reclaim_retired(&self) {
        let retired = self.state.lock().ok().map(|mut g| g.drain_all_retired());
        drop(retired);
    }

    pub fn update_dsp_b(&self, config: ToneDspConfig, bpm: f32, gain_b: f32) {
        self.update_dsp_b_keyed(config, bpm, gain_b, None);
    }

    pub fn update_dsp_b_versioned(&self, config: ToneDspConfig, bpm: f32, gain_b: f32, explicit_seq: Option<u64>) {
        self.update_dsp_b_keyed(config, bpm, gain_b, explicit_seq.map(|v| (v, 0, 0)));
    }

    pub fn update_dsp_b_keyed(&self, config: ToneDspConfig, bpm: f32, gain_b: f32, explicit_key: Option<ParamsVersionKey>) {
        let params = config.live_params();
        let retired = self.state.lock().ok().and_then(|mut g| {
            g.apply_params(explicit_key, params, bpm, gain_b).then(|| g.drain_all_retired())
        });
        drop(retired);
    }

    pub fn update_assets_b(&self, config: ToneDspConfig, assets: ToneDspAssets, bpm: f32, gain_b: f32) {
        let prepared = PreparedDspAssets::build(&config, &assets);
        self.update_prepared_assets_b_keyed(config, prepared, bpm, gain_b, None, None);
    }

    pub fn update_prepared_assets_b(&self, config: ToneDspConfig, prepared: PreparedDspAssets, bpm: f32, gain_b: f32) {
        self.update_prepared_assets_b_keyed(config, prepared, bpm, gain_b, None, None);
    }

    pub fn update_prepared_assets_b_versioned(
        &self, config: ToneDspConfig, prepared: PreparedDspAssets, bpm: f32, gain_b: f32,
        params_seq: Option<u64>, assets_seq: Option<u64>,
    ) {
        self.update_prepared_assets_b_keyed(config, prepared, bpm, gain_b, params_seq.map(|v| (v, 0, 0)), assets_seq);
    }

    pub fn update_prepared_assets_b_keyed(
        &self, config: ToneDspConfig, prepared: PreparedDspAssets, bpm: f32, gain_b: f32,
        params_key: Option<ParamsVersionKey>, assets_seq: Option<u64>,
    ) {
        let params = config.live_params();
        let retired = self.state.lock().ok().map(|mut g| {
            let (applied, drop_asset) = g.apply_assets(assets_seq, prepared);
            if applied { g.apply_params(params_key, params, bpm, gain_b); }
            (drop_asset, g.drain_all_retired())
        });
        drop(retired);
    }

    /// Swaps pre-built IR/NAM assets while applying `latest_params` only if `params_key >= next_params_key`.
    pub fn update_assets_only_b_keyed(
        &self, prepared: PreparedDspAssets, assets_seq: u64,
        latest_params: Option<(ParamsVersionKey, ToneDspConfig, f32, f32)>,
    ) {
        let prepared_params = latest_params.map(|(k, c, bpm, g)| (k, c.live_params(), bpm, g));
        let retired = self.state.lock().ok().map(|mut g| {
            let (applied, drop_asset) = g.apply_assets(Some(assets_seq), prepared);
            if applied && let Some((k, p, bpm, gain_b)) = prepared_params {
                g.apply_params(Some(k), p, bpm, gain_b);
            }
            (drop_asset, g.drain_all_retired())
        });
        drop(retired);
    }

    pub fn swap_dry_stage1_b(&self, dry_pcm: Arc<[f32]>) { self.swap_stage1_b(dry_pcm, None, None); }

    pub fn swap_stage1_b(&self, dry_pcm: Arc<[f32]>, dry_bypass_gain: Option<f32>, source_dsp: Option<PreparedLegacyShaper>) {
        let retired = self.state.lock().ok().map(|mut g| {
            g.next_dry_gen = g.next_dry_gen.wrapping_add(1);
            let swap = Stage1Swap { dry_gen: g.next_dry_gen, dry_pcm, dry_bypass_gain, source_dsp };
            (g.pending_dry_b.replace(swap), g.drain_all_retired())
        });
        drop(retired);
    }

    /// Atomically commits Stage 1 dry PCM, `dry_bypass_gain`, `PreparedLegacyShaper`, optional
    /// IR/NAM assets, and matching `(params_key, dsp, gain_b)` under one lock acquisition (A1).
    pub fn commit_stage1_b(&self, commit: Stage1Commit) {
        let Stage1Commit { dry_gen, dry_pcm, dry_bypass_gain, source_dsp, assets, params } = commit;
        let prepared_params = params.map(|(k, c, bpm, gain)| (k, c.live_params(), bpm, gain));
        let retired = self.state.lock().ok().map(|mut g| {
            let (old_dry, rej_dry, rej_shaper) = if dry_gen >= g.next_dry_gen {
                g.next_dry_gen = dry_gen;
                let swap = Stage1Swap { dry_gen, dry_pcm, dry_bypass_gain, source_dsp };
                (g.pending_dry_b.replace(swap), None, None)
            } else {
                (None, Some(dry_pcm), source_dsp)
            };
            let drop_asset = assets.and_then(|(a_seq, prepared)| g.apply_assets(Some(a_seq), prepared).1);
            if let Some((k, p, bpm, gain_b)) = prepared_params {
                g.apply_params(Some(k), p, bpm, gain_b);
            }
            (old_dry, rej_dry, rej_shaper, drop_asset, g.drain_all_retired())
        });
        drop(retired);
    }

    pub fn set_ab_mode(&self, mode: AbMode) {
        let retired = self.state.lock().ok().map(|mut g| {
            g.ab_mode = mode;
            g.drain_all_retired()
        });
        drop(retired);
    }
}

pub struct LiveToneSession {
    player: Player,
    pub control: LiveToneControl,
}

impl LiveToneSession {
    #[allow(clippy::too_many_arguments)]
    pub fn start(
        output: &AudioOutput, dry_a: Arc<[f32]>, dsp_a: ToneDspProcessor, gain_a: f32,
        dry_b: Arc<[f32]>, dsp_b: ToneDspProcessor, gain_b: f32, dry_bypass_gain: f32,
        guitar_gain: Arc<AtomicU32>,
    ) -> Result<Self, String> {
        let state = Arc::new(Mutex::new(LiveControlState {
            ab_mode: AbMode::DraftB, next_params_key: (0, 0, 0), next_assets_seq: 0, next_dry_gen: 0,
            pending_params_b: None, pending_assets_b: None, pending_dry_b: None,
            retired_assets: std::array::from_fn(|_| None),
            retired_dry: std::array::from_fn(|_| None),
            retired_shapers: std::array::from_fn(|_| None),
        }));
        let source = LiveToneSource {
            state: Arc::clone(&state), ab_mode: AbMode::DraftB, applied_params_key: (0, 0, 0),
            applied_assets_seq: 0, applied_dry_gen: 0, dry_a, dry_b, prev_dry_b: None,
            prev_dry_bypass_gain: dry_bypass_gain, pending_retire_dry: None,
            dry_fade_pos: CROSSFADE_FRAMES, dsp_a, dsp_b, gain_a, gain_b, prev_gain_b: gain_b,
            dry_bypass_gain, guitar_gain, cursor_a: 0, cursor_b: 0, prev_cursor_b: 0,
            block_a: vec![0.0; LIVE_BLOCK_FRAMES * 2], block_b: vec![0.0; LIVE_BLOCK_FRAMES * 2],
            block_dry: vec![0.0; LIVE_BLOCK_FRAMES * 2], out_block: vec![0.0; LIVE_BLOCK_FRAMES * 2],
            out_pos: LIVE_BLOCK_FRAMES * 2, out_len: LIVE_BLOCK_FRAMES * 2,
            fade_remaining: 0, fade_from: [0.0; 2], last_output: [0.0; 2],
        };
        let player = output.player()?;
        player.set_volume(1.0);
        player.append(output.mute_gate(source));
        Ok(Self { player, control: LiveToneControl { state } })
    }

    pub fn stop(&self) {
        self.player.stop();
        self.control.reclaim_retired();
    }

    pub fn set_paused(&self, paused: bool) {
        if paused { self.player.pause(); } else { self.player.play(); }
    }
}

struct LiveToneSource {
    state: Arc<Mutex<LiveControlState>>,
    ab_mode: AbMode,
    applied_params_key: ParamsVersionKey,
    applied_assets_seq: u64,
    applied_dry_gen: u64,
    dry_a: Arc<[f32]>,
    dry_b: Arc<[f32]>,
    prev_dry_b: Option<Arc<[f32]>>,
    prev_dry_bypass_gain: f32,
    pending_retire_dry: Option<Arc<[f32]>>,
    dry_fade_pos: usize,
    dsp_a: ToneDspProcessor,
    dsp_b: ToneDspProcessor,
    gain_a: f32,
    gain_b: f32,
    prev_gain_b: f32,
    dry_bypass_gain: f32,
    guitar_gain: Arc<AtomicU32>,
    cursor_a: usize,
    cursor_b: usize,
    prev_cursor_b: usize,
    block_a: Vec<f32>,
    block_b: Vec<f32>,
    block_dry: Vec<f32>,
    out_block: Vec<f32>,
    out_pos: usize,
    out_len: usize,
    fade_remaining: usize,
    fade_from: [f32; 2],
    last_output: [f32; 2],
}

impl LiveToneSource {
    fn arm_crossfade(&mut self) {
        self.fade_from = self.last_output;
        self.fade_remaining = CROSSFADE_FRAMES;
    }

    fn poll_updates(&mut self) {
        let mut should_crossfade = false;
        {
            let Ok(mut g) = self.state.try_lock() else { return };
            if let Some(finished) = self.pending_retire_dry.take() {
                self.pending_retire_dry = stash_retired(&mut g.retired_dry, finished);
            }
            if g.ab_mode != self.ab_mode {
                self.ab_mode = g.ab_mode;
                match self.ab_mode {
                    AbMode::BaselineA => self.dsp_a.reset_state(),
                    AbMode::DraftB => self.dsp_b.reset_state(),
                    AbMode::DryBypass => {}
                }
                should_crossfade = true;
            }
            if let Some((a_seq, prepared)) = g.pending_assets_b.take() {
                let to_retire = if a_seq >= self.applied_assets_seq {
                    self.applied_assets_seq = a_seq;
                    if self.ab_mode == AbMode::DraftB { should_crossfade = true; }
                    self.dsp_b.swap_prepared_assets_only(prepared)
                } else {
                    prepared
                };
                let _overflow = stash_retired(&mut g.retired_assets, to_retire);
            }
            if let Some(swap) = g.pending_dry_b.take() {
                if swap.dry_gen >= self.applied_dry_gen && swap.dry_pcm.len() >= 2 {
                    if let Some(old) = self.prev_dry_b.replace(Arc::clone(&self.dry_b)) {
                        let _overflow = stash_retired(&mut g.retired_dry, old);
                    }
                    self.prev_cursor_b = self.cursor_b;
                    self.prev_dry_bypass_gain = self.dry_bypass_gain;
                    self.dry_b = swap.dry_pcm;
                    let new_frames = (self.dry_b.len() / 2).max(1);
                    self.cursor_b %= new_frames;
                    if let Some(new_dry_gain) = swap.dry_bypass_gain { self.dry_bypass_gain = new_dry_gain; }
                    if let Some(source_dsp) = swap.source_dsp {
                        let retired = self.dsp_b.swap_source_dsp(source_dsp);
                        let _overflow = stash_retired(&mut g.retired_shapers, retired);
                        if self.ab_mode == AbMode::DraftB { should_crossfade = true; }
                    }
                    self.applied_dry_gen = swap.dry_gen;
                    self.dry_fade_pos = 0;
                } else {
                    let _overflow = stash_retired(&mut g.retired_dry, swap.dry_pcm);
                    if let Some(shaper) = swap.source_dsp {
                        let _overflow = stash_retired(&mut g.retired_shapers, shaper);
                    }
                }
            }
            if let Some((p_key, params, bpm, gain_b)) = g.pending_params_b.take()
                && p_key >= self.applied_params_key
            {
                let prev = self.dsp_b.live_params();
                let toggle_fade = params.bypass != prev.bypass || params.legacy_classic != prev.legacy_classic;
                self.dsp_b.update_live_params(params, bpm);
                self.gain_b = gain_b;
                self.applied_params_key = p_key;
                if toggle_fade && self.ab_mode == AbMode::DraftB {
                    should_crossfade = true;
                }
            }
        }
        if should_crossfade {
            self.arm_crossfade();
        }
    }

    fn read_stereo(buf: &[f32], frame: usize) -> [f32; 2] {
        let total = buf.len() / 2;
        if total == 0 { return [0.0, 0.0]; }
        let idx = (frame % total) * 2;
        [buf[idx], buf[idx + 1]]
    }

    fn render_next_block(&mut self) {
        self.poll_updates();
        let total_a = (self.dry_a.len() / 2).max(1);
        let total_b = (self.dry_b.len() / 2).max(1);
        let mut crossfade_finished = false;
        for i in 0..LIVE_BLOCK_FRAMES {
            let fa = (self.cursor_a + i) % total_a;
            let fb = (self.cursor_b + i) % total_b;
            let a_in = Self::read_stereo(&self.dry_a, fa);
            let mut b_in = Self::read_stereo(&self.dry_b, fb);
            if let Some(prev) = &self.prev_dry_b {
                if self.dry_fade_pos < CROSSFADE_FRAMES {
                    let t = self.dry_fade_pos as f32 / CROSSFADE_FRAMES as f32;
                    let old = Self::read_stereo(prev, self.prev_cursor_b + i);
                    self.block_dry[i * 2] = old[0] * self.prev_dry_bypass_gain * (1.0 - t) + b_in[0] * self.dry_bypass_gain * t;
                    self.block_dry[i * 2 + 1] = old[1] * self.prev_dry_bypass_gain * (1.0 - t) + b_in[1] * self.dry_bypass_gain * t;
                    b_in = [old[0] * (1.0 - t) + b_in[0] * t, old[1] * (1.0 - t) + b_in[1] * t];
                    self.dry_fade_pos += 1;
                } else {
                    self.block_dry[i * 2] = b_in[0] * self.dry_bypass_gain;
                    self.block_dry[i * 2 + 1] = b_in[1] * self.dry_bypass_gain;
                    crossfade_finished = true;
                }
            } else {
                self.block_dry[i * 2] = b_in[0] * self.dry_bypass_gain;
                self.block_dry[i * 2 + 1] = b_in[1] * self.dry_bypass_gain;
            }
            self.block_a[i * 2] = a_in[0];
            self.block_a[i * 2 + 1] = a_in[1];
            self.block_b[i * 2] = b_in[0];
            self.block_b[i * 2 + 1] = b_in[1];
        }
        if crossfade_finished && self.pending_retire_dry.is_none()
            && let Some(old) = self.prev_dry_b.take()
        {
            self.pending_retire_dry = Some(old);
        }
        self.cursor_a = (self.cursor_a + LIVE_BLOCK_FRAMES) % total_a;
        self.cursor_b = (self.cursor_b + LIVE_BLOCK_FRAMES) % total_b;
        self.prev_cursor_b = self.prev_cursor_b.wrapping_add(LIVE_BLOCK_FRAMES);
        // Only run the active DSP chain so Tone Studio never burns 2x FFT/FDN CPU on hidden lanes.
        match self.ab_mode {
            AbMode::BaselineA => self.dsp_a.process_interleaved(&mut self.block_a),
            AbMode::DraftB => self.dsp_b.process_interleaved(&mut self.block_b),
            AbMode::DryBypass => {}
        }

        let master = f32::from_bits(self.guitar_gain.load(Ordering::Relaxed)).clamp(0.0, 1.0);
        let g_start = self.prev_gain_b;
        let g_step = (self.gain_b - g_start) / LIVE_BLOCK_FRAMES as f32;
        self.prev_gain_b = self.gain_b;
        for i in 0..LIVE_BLOCK_FRAMES {
            let gb = g_start + g_step * (i + 1) as f32;
            let (raw_l, raw_r) = match self.ab_mode {
                AbMode::BaselineA => (self.block_a[i * 2] * self.gain_a, self.block_a[i * 2 + 1] * self.gain_a),
                AbMode::DraftB => (self.block_b[i * 2] * gb, self.block_b[i * 2 + 1] * gb),
                AbMode::DryBypass => (self.block_dry[i * 2], self.block_dry[i * 2 + 1]),
            };
            let (l, r) = if self.fade_remaining > 0 {
                let t = 1.0 - (self.fade_remaining as f32 / CROSSFADE_FRAMES as f32);
                self.fade_remaining -= 1;
                (self.fade_from[0] * (1.0 - t) + raw_l * t, self.fade_from[1] * (1.0 - t) + raw_r * t)
            } else {
                (raw_l, raw_r)
            };
            self.last_output = [l, r];
            self.out_block[i * 2] = soft_limit(l * master);
            self.out_block[i * 2 + 1] = soft_limit(r * master);
        }
        self.out_pos = 0;
        self.out_len = LIVE_BLOCK_FRAMES * 2;
    }
}

impl Iterator for LiveToneSource {
    type Item = f32;
    fn next(&mut self) -> Option<f32> {
        if self.out_pos >= self.out_len { self.render_next_block(); }
        let sample = self.out_block[self.out_pos];
        self.out_pos += 1;
        Some(sample)
    }
}

impl Source for LiveToneSource {
    fn current_span_len(&self) -> Option<usize> { None }
    fn channels(&self) -> NonZeroU16 { NonZeroU16::new(2).unwrap() }
    fn sample_rate(&self) -> NonZeroU32 { NonZeroU32::new(SAMPLE_RATE).unwrap() }
    fn total_duration(&self) -> Option<Duration> { None }
    fn try_seek(&mut self, _pos: Duration) -> Result<(), SeekError> {
        Err(SeekError::Other(Arc::new(io::Error::other("实时调音循环不支持直接定位。"))))
    }
}
