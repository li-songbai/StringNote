use super::{
    filters::{Biquad, FilterKind, OpticalCompressor, StereoChorus, StereoWidener, TempoDelay, TubeOverdrive2x},
    ir::{ImpulseResponse, StereoIrConvolver, builtin_ir},
    nam::{NamProcessor, ParsedNamModel},
    params::{AmpMode, LiveDspParams, ToneDspConfig},
    reverb::FdnReverb,
};
use crate::{GuitarTone, tone_shape::LegacyToneShaper};
use std::sync::Arc;

#[derive(Clone, Default)]
pub struct ToneDspAssets {
    pub ir: Option<Arc<ImpulseResponse>>,
    pub nam: Option<ParsedNamModel>,
}

/// Pre-initialized heavy DSP assets (FFT convolver + neural amp model) constructed off the
/// real-time audio thread so live asset hot-swapping performs zero allocation or FFT/NAM init.
pub struct PreparedDspAssets {
    convolver: StereoIrConvolver,
    nam: Option<NamProcessor>,
}

impl PreparedDspAssets {
    pub fn build(config: &ToneDspConfig, assets: &ToneDspAssets) -> Self {
        let cfg = config.sanitized();
        let resolved_ir = assets
            .ir
            .clone()
            .or_else(|| cfg.cabinet_ir.asset_id.as_deref().and_then(builtin_ir));
        let nam = if cfg.amp.mode == AmpMode::Nam {
            assets.nam.as_ref().and_then(NamProcessor::from_parsed)
        } else {
            None
        };
        Self {
            convolver: StereoIrConvolver::new(resolved_ir.as_deref()),
            nam,
        }
    }
}

/// Pre-built source-dependent classic shaper constructed off the audio thread so live builtin <->
/// external SF2 switches update `LegacyToneShaper` and `GuitarTone` in O(1) with 0 RT allocs (P1-1).
pub struct PreparedLegacyShaper {
    pub(crate) tone: GuitarTone,
    pub(crate) custom_sf2: bool,
    pub(crate) shaper: LegacyToneShaper,
}

impl PreparedLegacyShaper {
    pub fn new(rate: u32, tone: GuitarTone, custom_sf2: bool) -> Self {
        Self {
            tone,
            custom_sf2,
            shaper: LegacyToneShaper::new(rate, tone, custom_sf2),
        }
    }
}

pub struct ToneDspProcessor {
    rate: u32,
    tone: GuitarTone,
    params: LiveDspParams,
    bpm: f32,
    hpf: [Biquad; 2],
    low_shelf: [Biquad; 2],
    mid_peak: [Biquad; 2],
    high_shelf: [Biquad; 2],
    presence: [Biquad; 2],
    compressor: OpticalCompressor,
    overdrive: TubeOverdrive2x,
    nam: Option<NamProcessor>,
    convolver: StereoIrConvolver,
    chorus: StereoChorus,
    delay: TempoDelay,
    widener: StereoWidener,
    reverb: FdnReverb,
    legacy_shaper: LegacyToneShaper,
    was_bypassed: bool,
    was_legacy: bool,
    ir_active: bool,
}

impl ToneDspProcessor {
    pub fn new(
        rate: u32,
        tone: GuitarTone,
        custom_sf2: bool,
        config: &ToneDspConfig,
        assets: &ToneDspAssets,
        bpm: f32,
    ) -> Self {
        let params = config.live_params();
        let prepared = PreparedDspAssets::build(config, assets);
        let mut proc = Self {
            rate,
            tone,
            params,
            bpm: bpm.clamp(24.0, 360.0),
            hpf: [Biquad::identity(); 2],
            low_shelf: [Biquad::identity(); 2],
            mid_peak: [Biquad::identity(); 2],
            high_shelf: [Biquad::identity(); 2],
            presence: [Biquad::identity(); 2],
            compressor: OpticalCompressor::new(rate),
            overdrive: TubeOverdrive2x::new(rate),
            nam: prepared.nam,
            convolver: prepared.convolver,
            chorus: StereoChorus::new(rate),
            delay: TempoDelay::new(rate),
            widener: StereoWidener::new(rate),
            reverb: FdnReverb::new(rate),
            legacy_shaper: LegacyToneShaper::new(rate, tone, custom_sf2),
            was_bypassed: params.bypass,
            was_legacy: params.legacy_classic,
            ir_active: false,
        };
        proc.sync_filters();
        proc
    }

    pub fn set_timeline_start_frame(&mut self, start_frame: usize) {
        self.chorus.set_start_frame(start_frame);
    }

    /// Zero-allocation reset of all stateful DSP buffers (prevents frozen tail bursts on A/B or bypass toggles).
    pub fn reset_state(&mut self) {
        for ch in 0..2 {
            self.hpf[ch].reset();
            self.low_shelf[ch].reset();
            self.mid_peak[ch].reset();
            self.high_shelf[ch].reset();
            self.presence[ch].reset();
        }
        self.compressor.reset();
        self.overdrive.reset();
        if let Some(nam) = &mut self.nam {
            nam.reset();
        }
        self.convolver.reset();
        self.chorus.reset();
        self.delay.reset();
        self.widener.reset();
        self.reverb.reset();
        self.legacy_shaper.reset();
        self.ir_active = false;
    }

    pub fn live_params(&self) -> LiveDspParams {
        self.params
    }

    /// Real-time safe parameter update: copies only primitive floats with zero heap allocation/drop.
    pub fn update_live_params(&mut self, params: LiveDspParams, bpm: f32) {
        let mode_changed = params.bypass != self.params.bypass
            || params.legacy_classic != self.params.legacy_classic;
        self.params = params;
        self.bpm = bpm.clamp(24.0, 360.0);
        if mode_changed {
            self.reset_state();
        }
        self.sync_filters();
    }

    pub fn update_config(&mut self, config: &ToneDspConfig, bpm: f32) {
        self.update_live_params(config.live_params(), bpm);
    }

    /// Real-time safe O(1) swap of source-dependent tone category & `LegacyToneShaper` (P1-1).
    /// When `tone` and `custom_sf2` are unchanged, keeps the warm shaper intact and returns `next`
    /// so the caller drops it off the audio thread (0 allocs, 0 deallocs).
    pub fn swap_source_dsp(&mut self, next: PreparedLegacyShaper) -> PreparedLegacyShaper {
        if self.tone == next.tone && self.legacy_shaper.matches_source(next.tone, next.custom_sf2) {
            return next;
        }
        let old_tone = std::mem::replace(&mut self.tone, next.tone);
        let old_custom = self.legacy_shaper.is_custom();
        let old_shaper = std::mem::replace(&mut self.legacy_shaper, next.shaper);
        PreparedLegacyShaper {
            tone: old_tone,
            custom_sf2: old_custom,
            shaper: old_shaper,
        }
    }

    /// Real-time safe O(1) swap of pre-built convolver and NAM model without touching EQ/DSP params.
    pub fn swap_prepared_assets_only(&mut self, prepared: PreparedDspAssets) -> PreparedDspAssets {
        let old_convolver = std::mem::replace(&mut self.convolver, prepared.convolver);
        let old_nam = std::mem::replace(&mut self.nam, prepared.nam);
        self.ir_active = false;
        self.sync_filters();
        PreparedDspAssets { convolver: old_convolver, nam: old_nam }
    }

    /// Real-time safe O(1) swap of pre-built convolver and NAM model alongside params; returns
    /// the retired instances so the caller can drop them off the audio thread (0 allocs, 0 deallocs).
    pub fn install_prepared_assets(
        &mut self,
        params: LiveDspParams,
        prepared: PreparedDspAssets,
        bpm: f32,
    ) -> PreparedDspAssets {
        self.update_live_params(params, bpm);
        self.swap_prepared_assets_only(prepared)
    }

    pub fn swap_assets(&mut self, config: &ToneDspConfig, assets: &ToneDspAssets, bpm: f32) {
        let prepared = PreparedDspAssets::build(config, assets);
        let _ = self.install_prepared_assets(config.live_params(), prepared, bpm);
    }

    fn sync_filters(&mut self) {
        let eq = self.params.eq;
        for ch in 0..2 {
            self.hpf[ch].update(self.rate, eq.hpf_hz, 0.707, 0.0, FilterKind::HighPass);
            self.low_shelf[ch].update(self.rate, 220.0, 0.72, eq.low_db, FilterKind::LowShelf);
            self.mid_peak[ch].update(self.rate, eq.mid_hz, 1.15, eq.mid_db, FilterKind::Peaking);
            self.high_shelf[ch].update(self.rate, 2600.0, 0.72, eq.high_db, FilterKind::HighShelf);
            self.presence[ch].update(self.rate, 4400.0, 1.0, eq.presence_db, FilterKind::Peaking);
        }
        let effective_amp = if self.params.amp_mode == AmpMode::Nam && self.nam.is_none() {
            AmpMode::Edge
        } else {
            self.params.amp_mode
        };
        self.overdrive.update_tone(effective_amp, self.params.amp_tone);
        if let Some(nam) = &mut self.nam {
            nam.update_tone(self.rate, self.params.amp_tone);
        }
    }

    pub fn process_interleaved(&mut self, samples: &mut [f32]) {
        if samples.len() < 2 {
            return;
        }
        if self.params.bypass {
            if !self.was_bypassed {
                self.reset_state();
                self.was_bypassed = true;
            }
            return;
        }
        self.was_bypassed = false;
        if self.params.legacy_classic {
            if !self.was_legacy {
                self.reset_state();
                self.was_legacy = true;
            }
            self.legacy_shaper
                .process_interleaved(samples, crate::tone_shape::studio_tone());
            return;
        }
        if self.was_legacy {
            self.reset_state();
            self.was_legacy = false;
        }

        // 1. Input sanitize + HPF + Amp/Overdrive stage
        let amp_mode = self.params.amp_mode;
        let amp_gain = self.params.amp_gain;
        let is_electric = matches!(self.tone, GuitarTone::Electric | GuitarTone::Overdrive)
            || !matches!(amp_mode, AmpMode::Off);

        for frame in samples.as_chunks_mut::<2>().0 {
            let mut l = if frame[0].is_finite() { frame[0] } else { 0.0 };
            let mut r = if frame[1].is_finite() { frame[1] } else { 0.0 };
            l = self.hpf[0].tick(l);
            r = self.hpf[1].tick(r);
            if is_electric && !matches!(amp_mode, AmpMode::Off | AmpMode::Nam) {
                self.overdrive.process_frame(&mut l, &mut r, amp_mode, amp_gain);
            }
            frame[0] = l;
            frame[1] = r;
        }

        if amp_mode == AmpMode::Nam {
            if let Some(nam) = &mut self.nam {
                nam.process_interleaved(samples, amp_gain);
            } else {
                // Graceful fallback to Edge tube overdrive if external .nam asset is missing
                for frame in samples.as_chunks_mut::<2>().0 {
                    let mut l = frame[0];
                    let mut r = frame[1];
                    self.overdrive.process_frame(&mut l, &mut r, AmpMode::Edge, amp_gain);
                    frame[0] = l;
                    frame[1] = r;
                }
            }
        }

        // 2. Cabinet / Acoustic Body IR convolution
        if self.convolver.is_active() && self.params.cabinet_ir_mix > 0.004 {
            self.ir_active = true;
            self.convolver.process_interleaved(samples, self.params.cabinet_ir_mix);
        } else if self.ir_active {
            self.convolver.reset();
            self.ir_active = false;
        }

        // 3. Tone Stack EQ, Optical Compressor, Modulation (all categories), Width & Smooth FDN Reverb
        let comp_amt = self.params.compressor_amount;
        let chorus_mix = self.params.modulation.chorus_mix;
        let delay_mix = self.params.modulation.delay_mix;
        let delay_sub = self.params.modulation.delay_subdivision;
        let width = self.params.stereo_width;
        let rev = self.params.reverb;
        let bpm = self.bpm;

        for frame in samples.as_chunks_mut::<2>().0 {
            let mut l = frame[0];
            let mut r = frame[1];
            if !is_electric {
                self.compressor.process_frame(&mut l, &mut r, comp_amt);
            }
            l = self.presence[0].tick(self.high_shelf[0].tick(self.mid_peak[0].tick(self.low_shelf[0].tick(l))));
            r = self.presence[1].tick(self.high_shelf[1].tick(self.mid_peak[1].tick(self.low_shelf[1].tick(r))));
            if is_electric {
                self.compressor.process_frame(&mut l, &mut r, comp_amt);
            }
            self.chorus.process_frame(&mut l, &mut r, chorus_mix);
            self.delay.process_frame(&mut l, &mut r, delay_mix, bpm, delay_sub);
            self.widener.process_frame(&mut l, &mut r, width);
            self.reverb.process_frame(&mut l, &mut r, rev.mix, rev.room_size, rev.damping);
            frame[0] = if l.is_finite() { l } else { 0.0 };
            frame[1] = if r.is_finite() { r } else { 0.0 };
        }
    }
}
