#![cfg(feature = "test-support")]

use std::alloc::{GlobalAlloc, Layout, System};
use std::cell::Cell;
use std::sync::{Arc, atomic::AtomicU32};
use stringnote_audio::{
    AudioOutput, GuitarTone, LiveToneSession, PreparedDspAssets, PreparedLegacyShaper,
    Stage1Commit, ToneDspAssets, ToneDspConfig, ToneDspProcessor, render_tab_dry_pcm,
    resolve_tone_key,
};

struct CountingAlloc;

thread_local! {
    static COUNTING: Cell<bool> = const { Cell::new(false) };
    static ALLOCS: Cell<usize> = const { Cell::new(0) };
    static DEALLOCS: Cell<usize> = const { Cell::new(0) };
}

unsafe impl GlobalAlloc for CountingAlloc {
    unsafe fn alloc(&self, layout: Layout) -> *mut u8 {
        COUNTING.with(|active| {
            if active.get() {
                ALLOCS.with(|n| n.set(n.get() + 1));
            }
        });
        unsafe { System.alloc(layout) }
    }

    unsafe fn dealloc(&self, ptr: *mut u8, layout: Layout) {
        COUNTING.with(|active| {
            if active.get() {
                DEALLOCS.with(|n| n.set(n.get() + 1));
            }
        });
        unsafe { System.dealloc(ptr, layout) }
    }
}

#[global_allocator]
static GLOBAL: CountingAlloc = CountingAlloc;

fn measure_audio_thread<F: FnOnce()>(f: F) -> (usize, usize) {
    ALLOCS.with(|n| n.set(0));
    DEALLOCS.with(|n| n.set(0));
    COUNTING.with(|a| a.set(true));
    f();
    COUNTING.with(|a| a.set(false));
    (ALLOCS.with(Cell::get), DEALLOCS.with(Cell::get))
}

#[test]
fn p2_2_live_tone_audio_thread_performs_zero_allocs_and_zero_deallocs_on_eq_ir_and_dry_swaps() {
    let (output, rx) = AudioOutput::in_memory();
    let resolved = resolve_tone_key("builtin:steel-warm-fingerstyle").unwrap();
    let chord = stringnote_score::chord_audition_step([None, Some(3), Some(2), Some(0), Some(1), Some(0)], "").unwrap();
    let dry1 = Arc::<[f32]>::from(
        render_tab_dry_pcm(
            [chord.clone()],
            110.0,
            &resolved.bank,
            resolved.bank_number,
            resolved.patch_number,
            resolved.performance,
            false,
        )
        .unwrap(),
    );
    let dry2 = Arc::<[f32]>::from(
        render_tab_dry_pcm(
            [chord],
            120.0,
            &resolved.bank,
            resolved.bank_number,
            resolved.patch_number,
            resolved.performance,
            false,
        )
        .unwrap(),
    );

    let dsp_a = ToneDspProcessor::new(48_000, resolved.category, false, &resolved.dsp, &resolved.dsp_assets, 110.0);
    let dsp_b = ToneDspProcessor::new(48_000, resolved.category, false, &resolved.dsp, &resolved.dsp_assets, 110.0);
    let session = LiveToneSession::start(
        &output,
        Arc::clone(&dry1),
        dsp_a,
        resolved.calibration.chord_studio_on,
        Arc::clone(&dry1),
        dsp_b,
        resolved.calibration.chord_studio_on,
        resolved.calibration.chord_studio_off,
        Arc::new(AtomicU32::new(0.8_f32.to_bits())),
    )
    .unwrap();
    let mut source = rx.recv().unwrap();

    // Warm up initial block
    for _ in 0..512 {
        let _ = source.next();
    }

    // 1. Steady playback (4 blocks = 2048 interleaved samples)
    let (a1, d1) = measure_audio_thread(|| {
        for _ in 0..2048 {
            let _ = source.next();
        }
    });
    assert_eq!((a1, d1), (0, 0), "steady playback must have 0 allocs / 0 deallocs");

    // 2. Live EQ adjustment
    let mut eq_cfg = resolved.dsp.clone();
    eq_cfg.eq.low_db = 4.5;
    eq_cfg.eq.high_db = 3.0;
    session.control.update_dsp_b(eq_cfg.clone(), 110.0, resolved.calibration.chord_studio_on);
    let (a2, d2) = measure_audio_thread(|| {
        for _ in 0..2048 {
            let _ = source.next();
        }
    });
    assert_eq!((a2, d2), (0, 0), "live EQ adjustment must have 0 allocs / 0 deallocs on audio thread");

    // 3. Switch Cabinet IR (prepared off-thread, swapped on-thread)
    let mut ir_cfg = eq_cfg.clone();
    ir_cfg.cabinet_ir.asset_id = Some("builtin:ir-om".into());
    let prepared = PreparedDspAssets::build(&ir_cfg, &resolved.dsp_assets);
    session.control.update_prepared_assets_b(ir_cfg.clone(), prepared, 110.0, resolved.calibration.chord_studio_on);
    let (a3, d3) = measure_audio_thread(|| {
        for _ in 0..2048 {
            let _ = source.next();
        }
    });
    assert_eq!((a3, d3), (0, 0), "cabinet IR swap must have 0 allocs / 0 deallocs on audio thread");

    // Reclaim off audio thread, then swap IR a second time to verify recycle slots retain full capacity
    session.control.reclaim_retired();
    ir_cfg.cabinet_ir.asset_id = Some("builtin:ir-uk-4x12".into());
    let prepared2 = PreparedDspAssets::build(&ir_cfg, &resolved.dsp_assets);
    session.control.update_prepared_assets_b(ir_cfg, prepared2, 110.0, resolved.calibration.chord_studio_on);
    let (a3b, d3b) = measure_audio_thread(|| {
        for _ in 0..2048 {
            let _ = source.next();
        }
    });
    assert_eq!((a3b, d3b), (0, 0), "second IR swap after reclaim must still have 0 allocs / 0 deallocs");

    // 4. Swap dry Stage 1 PCM and run well past the 480-frame crossfade so old dry_b retires
    session.control.swap_dry_stage1_b(Arc::clone(&dry2));
    drop(dry1);
    drop(dry2);
    let (a4, d4) = measure_audio_thread(|| {
        for _ in 0..4096 {
            let _ = source.next();
        }
    });
    assert_eq!((a4, d4), (0, 0), "dry PCM swap + post-crossfade retirement must have 0 allocs / 0 deallocs on audio thread");

    session.stop();
}

#[test]
fn p2_1_classic_electric_live_preview_preserves_reflection_and_zero_allocs() {
    let resolved = resolve_tone_key("builtin:classic-electric").unwrap();
    assert!(resolved.dsp.legacy_classic);

    // 1. Verify 256-frame block processing matches whole-buffer processing AND keeps the 29.7-58.7 ms reflection tail
    let frames = 4096;
    let mut whole = vec![0.0_f32; frames * 2];
    whole[0] = 0.8;
    whole[1] = 0.8;
    let mut chunked = whole.clone();

    let mut proc_whole = ToneDspProcessor::new(
        48_000,
        GuitarTone::Electric,
        false,
        &resolved.dsp,
        &resolved.dsp_assets,
        110.0,
    );
    proc_whole.process_interleaved(&mut whole);

    let mut proc_chunked = ToneDspProcessor::new(
        48_000,
        GuitarTone::Electric,
        false,
        &resolved.dsp,
        &resolved.dsp_assets,
        110.0,
    );
    for chunk in chunked.chunks_mut(256 * 2) {
        proc_chunked.process_interleaved(chunk);
    }

    let max_diff = whole
        .iter()
        .zip(&chunked)
        .map(|(a, b)| (a - b).abs())
        .fold(0.0_f32, f32::max);
    assert!(
        max_diff < 1e-6,
        "P2-1: classic electric chunked preview must match whole-buffer DSP, max_diff={max_diff}"
    );
    let tail_peak = chunked[1400 * 2..]
        .iter()
        .fold(0.0_f32, |m, s| m.max(s.abs()));
    assert!(
        tail_peak > 0.01,
        "P2-1: classic electric 256-frame streaming must preserve 29.7-58.7 ms reflection tail, got {tail_peak}"
    );

    // 2. Verify live audio thread performs 0 allocs & 0 deallocs on classic electric playback
    let (output, rx) = AudioOutput::in_memory();
    let dry = Arc::<[f32]>::from(vec![0.15_f32; 4096 * 2]);
    let dsp_a = ToneDspProcessor::new(48_000, GuitarTone::Electric, false, &resolved.dsp, &resolved.dsp_assets, 110.0);
    let dsp_b = ToneDspProcessor::new(48_000, GuitarTone::Electric, false, &resolved.dsp, &resolved.dsp_assets, 110.0);
    let session = LiveToneSession::start(
        &output,
        Arc::clone(&dry),
        dsp_a,
        1.0,
        Arc::clone(&dry),
        dsp_b,
        1.0,
        1.0,
        Arc::new(AtomicU32::new(0.8_f32.to_bits())),
    )
    .unwrap();
    let mut source = rx.recv().unwrap();
    for _ in 0..512 {
        let _ = source.next();
    }
    let (allocs, deallocs) = measure_audio_thread(|| {
        for _ in 0..2048 {
            let _ = source.next();
        }
    });
    assert_eq!(
        (allocs, deallocs),
        (0, 0),
        "P2-1: classic electric live preview must perform 0 allocs / 0 deallocs"
    );

    // P1-1: Swapping Stage 1 dry PCM + dry_bypass_gain + PreparedLegacyShaper (builtin -> external SF2)
    // must ALSO perform 0 allocs & 0 deallocs on the audio thread!
    let dry2 = Arc::<[f32]>::from(vec![0.12_f32; 4096 * 2]);
    let next_shaper = PreparedLegacyShaper::new(48_000, GuitarTone::Overdrive, true);
    session.control.swap_stage1_b(Arc::clone(&dry2), Some(1.35), Some(next_shaper));
    drop(dry);
    drop(dry2);
    let (s_allocs, s_deallocs) = measure_audio_thread(|| {
        for _ in 0..4096 {
            let _ = source.next();
        }
    });
    assert_eq!(
        (s_allocs, s_deallocs),
        (0, 0),
        "P1-1: live Stage 1 SF2 + LegacyToneShaper + dry_bypass_gain swap must perform 0 allocs / 0 deallocs"
    );
    session.stop();
}

#[test]
fn p1_3_audio_thread_seq_prevents_older_dsp_params_from_overwriting_newer_asset_update() {
    let (output, rx) = AudioOutput::in_memory();
    // Steady 440 Hz sine wave so block peak directly reveals effective gain_b
    let dry_vec: Vec<f32> = (0..4096)
        .flat_map(|i| {
            let s = (i as f32 * 440.0 * std::f32::consts::TAU / 48_000.0).sin() * 0.25;
            [s, s]
        })
        .collect();
    let dry = Arc::<[f32]>::from(dry_vec);
    let bypass_cfg = ToneDspConfig {
        bypass: true,
        ..ToneDspConfig::default()
    };
    let empty_assets = ToneDspAssets::default();
    let dsp_a = ToneDspProcessor::new(48_000, GuitarTone::Electric, false, &bypass_cfg, &empty_assets, 120.0);
    let dsp_b = ToneDspProcessor::new(48_000, GuitarTone::Electric, false, &bypass_cfg, &empty_assets, 120.0);
    let session = LiveToneSession::start(
        &output,
        Arc::clone(&dry),
        dsp_a,
        1.0,
        Arc::clone(&dry),
        dsp_b,
        1.0,
        1.0,
        Arc::new(AtomicU32::new(1.0_f32.to_bits())),
    )
    .unwrap();
    let mut source = rx.recv().unwrap();
    for _ in 0..512 {
        let _ = source.next();
    }

    // Repro: submit older param update (gain=0.25) followed immediately by newer asset+param update (gain=1.0).
    let prepared = PreparedDspAssets::build(&bypass_cfg, &empty_assets);
    session.control.update_dsp_b(bypass_cfg.clone(), 120.0, 0.25);
    session.control.update_prepared_assets_b(bypass_cfg.clone(), prepared, 120.0, 1.0);

    let mut block_peaks = [0.0_f32; 4];
    let (allocs, deallocs) = measure_audio_thread(|| {
        for peak in &mut block_peaks {
            let mut m = 0.0_f32;
            for _ in 0..512 {
                m = m.max(source.next().unwrap_or(0.0).abs());
            }
            *peak = m;
        }
    });
    assert_eq!((allocs, deallocs), (0, 0), "P1-3: unified seq swap must remain allocation-free");
    for (idx, peak) in block_peaks.iter().enumerate() {
        assert!(
            *peak > 0.20,
            "P1-3: block {} regressed to stale gain=0.25 (peak={peak}, expected ~0.25 for gain=1.0)",
            idx + 1
        );
    }

    // Explicit out-of-order versioned calls: newer v=5 followed by stale v=4 MUST keep gain=1.0.
    let prepared2 = PreparedDspAssets::build(&bypass_cfg, &empty_assets);
    session.control.update_prepared_assets_b_versioned(
        bypass_cfg.clone(),
        prepared2,
        120.0,
        1.0,
        Some(5),
        Some(5),
    );
    session.control.update_dsp_b_versioned(bypass_cfg.clone(), 120.0, 0.10, Some(4));

    let mut versioned_peaks = [0.0_f32; 4];
    for peak in &mut versioned_peaks {
        let mut m = 0.0_f32;
        for _ in 0..512 {
            m = m.max(source.next().unwrap_or(0.0).abs());
        }
        *peak = m;
    }
    for (idx, peak) in versioned_peaks.iter().enumerate() {
        assert!(
            *peak > 0.20,
            "P1-3: stale versioned update v=4 overwrote v=5 on block {} (peak={peak})",
            idx + 1
        );
    }

    // A1: atomic commit_stage1_b with key (6, 1, 0) followed by late stale key (6, 0, 0)
    // MUST keep gain=1.0 AND perform 0 allocs / 0 deallocs on the audio thread!
    let dry_new = Arc::<[f32]>::from(vec![0.25_f32; 4096 * 2]);
    let next_shaper = PreparedLegacyShaper::new(48_000, GuitarTone::Electric, true);
    let prep_commit = PreparedDspAssets::build(&bypass_cfg, &empty_assets);
    session.control.commit_stage1_b(Stage1Commit {
        dry_gen: 1,
        dry_pcm: Arc::clone(&dry_new),
        dry_bypass_gain: Some(1.0),
        source_dsp: Some(next_shaper),
        assets: Some((6, prep_commit)),
        params: Some(((6, 1, 0), bypass_cfg.clone(), 120.0, 1.0)),
    });
    // Preempted thread calibrated on old dry_gen=0 arrives late with (6, 0, 0) -> MUST be rejected!
    session.control.update_dsp_b_keyed(bypass_cfg, 120.0, 0.15, Some((6, 0, 0)));
    drop(dry);
    drop(dry_new);

    let mut a1_peaks = [0.0_f32; 4];
    let (a1_allocs, a1_deallocs) = measure_audio_thread(|| {
        for peak in &mut a1_peaks {
            let mut m = 0.0_f32;
            for _ in 0..1024 {
                m = m.max(source.next().unwrap_or(0.0).abs());
            }
            *peak = m;
        }
    });
    assert_eq!((a1_allocs, a1_deallocs), (0, 0), "A1: atomic Stage1Commit + stale 3-tuple rejection must do 0 RT allocs/deallocs");
    for (idx, peak) in a1_peaks.iter().enumerate() {
        assert!(
            *peak > 0.20,
            "A1: stale (6, 0, 0) overwrote (6, 1, 0) on block {} (peak={peak})",
            idx + 1
        );
    }
    session.stop();
}
