use super::{
    pack::{
        export_pack_bytes, export_pack_spec, export_recipe_json, export_recipe_spec,
        import_pack_bytes, import_recipe_bytes,
    },
    store::ToneStore,
};
use std::{fs, io::Write, sync::Mutex};
use stringnote_audio::{AmpMode, GuitarTone, ToneDspConfig, TonePresetSpec};
use zip::{CompressionMethod, ZipWriter, write::SimpleFileOptions};

pub(crate) static TONE_STORE_TEST_LOCK: Mutex<()> = Mutex::new(());

struct StoreRegistryGuard;
impl Drop for StoreRegistryGuard {
    fn drop(&mut self) {
        for tone in [GuitarTone::Steel, GuitarTone::Nylon, GuitarTone::Electric, GuitarTone::Overdrive] {
            let _ = stringnote_audio::set_custom_soundfont(tone, None);
        }
        let _ = stringnote_audio::clear_registered_presets();
    }
}

fn sample_ir_wav() -> Vec<u8> {
    let mut wav = Vec::new();
    let data_bytes = 64u32 * 2;
    wav.extend_from_slice(b"RIFF");
    wav.extend_from_slice(&(36 + data_bytes).to_le_bytes());
    wav.extend_from_slice(b"WAVEfmt ");
    wav.extend_from_slice(&16u32.to_le_bytes());
    wav.extend_from_slice(&1u16.to_le_bytes());
    wav.extend_from_slice(&1u16.to_le_bytes());
    wav.extend_from_slice(&48_000u32.to_le_bytes());
    wav.extend_from_slice(&(48_000u32 * 2).to_le_bytes());
    wav.extend_from_slice(&2u16.to_le_bytes());
    wav.extend_from_slice(&16u16.to_le_bytes());
    wav.extend_from_slice(b"data");
    wav.extend_from_slice(&data_bytes.to_le_bytes());
    for i in 0..64 {
        let v: i16 = if i == 0 { 22_000 } else if i == 8 { -6_000 } else { 0 };
        wav.extend_from_slice(&v.to_le_bytes());
    }
    wav
}

#[test]
fn tone_store_deduplicates_assets_protects_references_and_roundtrips_packs() {
    let _lock = TONE_STORE_TEST_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let _guard = StoreRegistryGuard;
    let dir = tempfile::tempdir().unwrap();
    let store = ToneStore::load(dir.path(), false);

    // 1. Catalog exposes all 14 builtin presets + 4 builtin IRs
    let catalog = store.catalog().unwrap();
    assert_eq!(catalog.presets.len(), 14);
    assert_eq!(catalog.builtin_irs.len(), 4);

    // 2. Import IR twice -> SHA-256 deduplicated to 1 entry
    let wav = sample_ir_wav();
    let ir1 = store.import_ir_bytes("MyCab.wav", &wav).unwrap();
    let ir2 = store.import_ir_bytes("MyCabCopy.wav", &wav).unwrap();
    assert_eq!(ir1.id, ir2.id);
    assert_eq!(store.catalog().unwrap().assets.len(), 1);

    // 3. Save custom preset referencing the external IR
    let mut custom: TonePresetSpec = store.get_preset("builtin:electric-blues").unwrap();
    custom.id = String::new();
    custom.name = "自定义布鲁斯箱体".into();
    custom.dsp.cabinet_ir.asset_id = Some(ir1.id.clone());
    custom.dsp.cabinet_ir.mix = 0.90;
    let saved = store.save_preset(custom).unwrap();
    assert!(saved.id.starts_with("usr-"));

    // 4. Delete referenced asset without rebind -> blocked and reports affected preset
    let blocked = store.delete_asset(&ir1.id, false).unwrap();
    assert!(!blocked.deleted);
    assert_eq!(blocked.affected_presets, vec!["自定义布鲁斯箱体".to_string()]);

    // 5. Export full .xianpu-tone.zip pack (with IR) and import into a fresh store
    let pack = export_pack_bytes(&store, &saved.id, true).unwrap();
    let dir2 = tempfile::tempdir().unwrap();
    let store2 = ToneStore::load(dir2.path(), false);
    let imported = import_pack_bytes(&store2, &pack).unwrap();
    assert!(imported.warnings.is_empty(), "full pack import should have no warnings: {:?}", imported.warnings);
    assert_eq!(imported.preset.name, "自定义布鲁斯箱体");
    assert_eq!(imported.preset.dsp.cabinet_ir.asset_id.as_deref(), Some(ir1.id.as_str()));

    // 6. Export recipe-only JSON and import into a fresh store without the external IR -> graceful fallback warning
    let recipe = export_recipe_json(&store, &saved.id).unwrap();
    let dir3 = tempfile::tempdir().unwrap();
    let store3 = ToneStore::load(dir3.path(), false);
    let rec_imported = import_recipe_bytes(&store3, recipe.as_bytes()).unwrap();
    assert!(!rec_imported.warnings.is_empty());
    assert!(rec_imported.preset.dsp.cabinet_ir.asset_id.is_none());

    // 7. Rebind-and-delete clears reference cleanly
    let deleted = store.delete_asset(&ir1.id, true).unwrap();
    assert!(deleted.deleted);
    assert!(store.get_preset(&saved.id).unwrap().dsp.cabinet_ir.asset_id.is_none());
}

#[test]
fn tone_pack_importer_rejects_path_traversal_and_malformed_archives() {
    let _lock = TONE_STORE_TEST_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let _guard = StoreRegistryGuard;
    let dir = tempfile::tempdir().unwrap();
    let store = ToneStore::load(dir.path(), false);

    // Path traversal zip must be rejected
    let mut bad_zip = std::io::Cursor::new(Vec::new());
    {
        let mut w = ZipWriter::new(&mut bad_zip);
        w.start_file("../evil.json", SimpleFileOptions::default().compression_method(CompressionMethod::Stored))
            .unwrap();
        w.write_all(b"{}").unwrap();
        w.finish().unwrap();
    }
    assert!(import_pack_bytes(&store, &bad_zip.into_inner()).is_err());
    assert!(import_pack_bytes(&store, b"not a zip").is_err());
}

#[test]
fn legacy_xpsf2v1_slot_migrates_without_deleting_original() {
    let _lock = TONE_STORE_TEST_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let _guard = StoreRegistryGuard;
    let dir = tempfile::tempdir().unwrap();
    let legacy_dir = dir.path().join("soundfonts");
    fs::create_dir_all(&legacy_dir).unwrap();
    let nylon_sf2 = include_bytes!("../../../../../assets/SoundFonts/guitar_nylon.sf2");
    let mut slot_bytes = b"XPSF2V1\nOldNylon.sf2\0".to_vec();
    slot_bytes.extend_from_slice(nylon_sf2);
    let slot_file = legacy_dir.join("nylon.tone");
    fs::write(&slot_file, &slot_bytes).unwrap();

    // T01: Simulate real startup sequence: SoundFontSlots::load runs BEFORE ToneStore::load.
    let _legacy_slots = crate::soundfont_slots::SoundFontSlots::load(dir.path(), false);
    let store = ToneStore::load(dir.path(), false);
    // Original legacy file must remain untouched on disk for recovery
    assert!(slot_file.exists());
    let catalog = store.catalog().unwrap();
    assert!(catalog.presets.iter().any(|p| p.id == "usr-legacy-nylon"));
    assert_eq!(catalog.category_defaults.get("nylon").map(String::as_str), Some("usr-legacy-nylon"));

    // Selecting a new Tone Studio default MUST override the old legacy slot (T01).
    store
        .set_category_default("nylon", Some("builtin:nylon-warm".into()))
        .unwrap();
    let resolved = stringnote_audio::resolve_guitar_tone(GuitarTone::Nylon).unwrap();
    assert_eq!(resolved.preset_id, "builtin:nylon-warm");
    // Resetting default to None also falls back to built-in rather than resurrecting legacy:nylon.
    store.set_category_default("nylon", None).unwrap();
    let resolved_reset = stringnote_audio::resolve_guitar_tone(GuitarTone::Nylon).unwrap();
    assert_eq!(resolved_reset.preset_id, "builtin:nylon-warm");

    let _ = ToneDspConfig::default();
    let _ = AmpMode::Off;
}

#[test]
fn t05_startup_loads_zero_external_sf2_and_resolves_lazily_within_lru_cap() {
    let _lock = TONE_STORE_TEST_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let _guard = StoreRegistryGuard;
    let dir = tempfile::tempdir().unwrap();
    let store = ToneStore::load(dir.path(), false);
    let base_sf2 = include_bytes!("../../../../../assets/SoundFonts/guitar_nylon.sf2");

    // Import 3 distinct external SF2 assets (by tweaking harmless RIFF padding / comment byte is risky,
    // so use our 3 distinct bundled SF2 banks as 3 separate external assets).
    let banks: [(&str, &[u8]); 3] = [
        ("ext_nylon.sf2", base_sf2),
        ("ext_elec.sf2", include_bytes!("../../../../../assets/SoundFonts/guitar_electric_clean.sf2")),
        ("ext_steel.sf2", include_bytes!("../../../../../assets/SoundFonts/guitar_acoustic.sf2")),
    ];
    let mut ids = Vec::new();
    for (i, (name, bytes)) in banks.into_iter().enumerate() {
        let meta = store.import_sf2_bytes(name, bytes).unwrap();
        let mut spec = store.get_preset("builtin:steel-warm-fingerstyle").unwrap();
        spec.id = format!("usr-lazy-{i}");
        spec.name = format!("Lazy {i}");
        spec.source.kind = "external".into();
        spec.source.asset_id = meta.id;
        spec.source.asset_sha256 = Some(meta.sha256);
        let saved = store.save_preset(spec).unwrap();
        ids.push(saved.id);
    }
    drop(store);

    // Cold reload: MUST NOT eagerly load or calibrate any external SF2/IR/NAM assets!
    let fresh = ToneStore::load(dir.path(), false);
    assert_eq!(fresh.ram_cache_counts(), (0, 0, 0), "T05: startup must not eagerly load external assets");

    // Resolve all 3 custom presets on demand via global resolve_tone_key -> LRU cap stays <= 2
    for id in &ids {
        let resolved = stringnote_audio::resolve_tone_key(id).unwrap();
        assert_eq!(&resolved.preset_id, id);
    }
    assert!(
        fresh.ram_cache_counts().0 <= 2,
        "T05: SF2 LRU cache must stay <= 2, got {}",
        fresh.ram_cache_counts().0
    );
}

#[test]
fn t06_competing_playback_and_stop_cancel_tone_studio_cleanly() {
    let _lock = TONE_STORE_TEST_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let _guard = StoreRegistryGuard;
    use super::studio::{StartStudioLoopParams, ToneStudioState, template_steps};
    use crate::backing::BackingState;
    use stringnote_audio::{AbMode, AudioOutput};

    let dir = tempfile::tempdir().unwrap();
    let store = ToneStore::load(dir.path(), false);
    let (audio, _outputs) = AudioOutput::in_memory();
    let backing = BackingState::with_in_memory_audio(audio);
    let studio = ToneStudioState::default();

    let baseline = store.get_preset("builtin:classic-steel").unwrap();
    let draft = store.get_preset("builtin:steel-warm-fingerstyle").unwrap();
    let (steps, bpm) = template_steps("arpeggio");

    studio
        .start_loop(
            &backing,
            &store,
            StartStudioLoopParams { steps, bpm, baseline, draft, ab_mode: AbMode::DraftB, session: None },
        )
        .unwrap();
    assert!(studio.is_active());

    // Competing host lifecycle event (library restore) MUST stop Tone Studio automatically
    backing.clear_for_library_restore(None).unwrap();
    assert!(!studio.is_active(), "T06: library restore must stop active Tone Studio loop");

    // Start again, then verify Android interruption stops Tone Studio automatically
    let (steps2, bpm2) = template_steps("strum");
    studio
        .start_loop(
            &backing,
            &store,
            StartStudioLoopParams {
                steps: steps2,
                bpm: bpm2,
                baseline: store.get_preset("builtin:classic-steel").unwrap(),
                draft: store.get_preset("builtin:steel-crisp-strum").unwrap(),
                ab_mode: AbMode::DraftB,
                session: None,
            },
        )
        .unwrap();
    assert!(studio.is_active());
    let _ = backing
        .handle_android_interruption(crate::backing::coordinator::InterruptionKind::BackgroundStop)
        .unwrap();
    assert!(!studio.is_active(), "T06: Android interruption must stop active Tone Studio loop");
}

#[test]
fn t09_and_t11_export_uses_unsaved_draft_and_enforces_pack_size_limits() {
    let _lock = TONE_STORE_TEST_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let _guard = StoreRegistryGuard;
    let dir = tempfile::tempdir().unwrap();
    let store = ToneStore::load(dir.path(), false);

    // T09: Export unsaved draft directly (never saved to disk)
    let mut unsaved = store.get_preset("builtin:steel-warm-fingerstyle").unwrap();
    unsaved.name = "未保存精调草稿".into();
    unsaved.dsp.eq.low_db = 5.5;
    unsaved.dsp.reverb.mix = 0.44;

    let recipe = export_recipe_spec(&unsaved).unwrap();
    let parsed: TonePresetSpec = serde_json::from_str(&recipe).unwrap();
    assert_eq!(parsed.name, "未保存精调草稿");
    assert!((parsed.dsp.eq.low_db - 5.5).abs() < 1e-4);

    let pack = export_pack_spec(&store, &unsaved, false).unwrap();
    let imported = import_pack_bytes(&store, &pack).unwrap();
    assert_eq!(imported.preset.name, "未保存精调草稿");
    assert!((imported.preset.dsp.eq.low_db - 5.5).abs() < 1e-4);

    // T11: Exporting a preset whose recipe JSON alone exceeds MAX_RECIPE_BYTES (256 KiB) is rejected
    let mut huge = unsaved.clone();
    huge.author = "A".repeat(300 * 1024);
    assert!(export_recipe_spec(&huge).is_err());
    assert!(export_pack_spec(&store, &huge, false).is_err());
}

#[test]
fn p1_4_quick_sf2_slots_and_tone_studio_share_single_authoritative_registry() {
    let _lock = TONE_STORE_TEST_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let _guard = StoreRegistryGuard;

    let dir = tempfile::tempdir().unwrap();
    let slots = crate::soundfont_slots::SoundFontSlots::load(dir.path(), false);
    let store = ToneStore::load(dir.path(), false);

    // 1. User selects a built-in Tone Studio preset first
    store
        .set_category_default("nylon", Some("builtin:nylon-warm".into()))
        .unwrap();
    let r1 = stringnote_audio::resolve_guitar_tone(GuitarTone::Nylon).unwrap();
    assert_eq!(r1.preset_id, "builtin:nylon-warm");
    assert!(!r1.custom_sf2);

    // 2. User replaces nylon SF2 via Settings 4-slot quick replace -> MUST immediately take effect!
    let nylon_bytes = include_bytes!("../../../../../assets/SoundFonts/guitar_nylon.sf2");
    let src = crate::soundfont_slots::install_soundfont_into_store(
        &slots,
        &store,
        "nylon",
        "CustomNylon.sf2",
        nylon_bytes,
    )
    .unwrap();
    assert_eq!(src.source.as_deref(), Some("CustomNylon.sf2"));
    let r2 = stringnote_audio::resolve_guitar_tone(GuitarTone::Nylon).unwrap();
    assert_eq!(r2.preset_id, "usr-slot-nylon");
    assert!(r2.custom_sf2, "P1-4: quick slot SF2 replace must activate external custom SF2");

    let sources = crate::soundfont_slots::quick_slot_sources(&store, &std::array::from_fn(|_| Default::default())).unwrap();
    assert_eq!(sources[1].source.as_deref(), Some("CustomNylon.sf2"));

    // 3. User switches back to a Tone Studio preset -> immediately overrides again
    store
        .set_category_default("nylon", Some("builtin:nylon-solo".into()))
        .unwrap();
    let r3 = stringnote_audio::resolve_guitar_tone(GuitarTone::Nylon).unwrap();
    assert_eq!(r3.preset_id, "builtin:nylon-solo");
    assert!(!r3.custom_sf2);
    let sources_after = crate::soundfont_slots::quick_slot_sources(&store, &std::array::from_fn(|_| Default::default())).unwrap();
    assert!(sources_after[1].source.is_none());

    // 4. Replace again then reset via Settings quick slot -> restores built-in default cleanly
    crate::soundfont_slots::install_soundfont_into_store(
        &slots,
        &store,
        "nylon",
        "CustomNylon.sf2",
        nylon_bytes,
    )
    .unwrap();
    crate::soundfont_slots::reset_soundfont_in_store(&slots, &store, "nylon").unwrap();
    let r4 = stringnote_audio::resolve_guitar_tone(GuitarTone::Nylon).unwrap();
    assert_eq!(r4.preset_id, "builtin:nylon-warm");
    assert!(!r4.custom_sf2);
}

#[test]
fn nam_import_validates_real_and_corrupt_models_and_runs_in_dsp_chain() {
    let _lock = TONE_STORE_TEST_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let _guard = StoreRegistryGuard;
    let dir = tempfile::tempdir().unwrap();
    let store = ToneStore::load(dir.path(), false);

    // Reject empty / invalid JSON / unsupported architecture
    assert!(store.import_nam_bytes("empty.nam", b"").is_err());
    assert!(store.import_nam_bytes("bad.nam", b"{not json").is_err());
    assert!(
        store
            .import_nam_bytes(
                "unsupported.nam",
                br#"{"version":"0.5.4","architecture":"ConvNet","config":{},"weights":[]}"#
            )
            .is_err()
    );

    // Minimal valid NAM Linear model JSON
    let valid_nam = br#"{
        "version": "0.5.4",
        "architecture": "Linear",
        "config": { "receptive_field": 4, "bias": false },
        "weights": [0.85, 0.12, -0.04, 0.01],
        "sample_rate": 48000
    }"#;
    let meta = store.import_nam_bytes("TestAmp.nam", valid_nam).expect("import valid NAM");
    assert_eq!(meta.kind, super::assets::ToneAssetKind::Nam);
    assert!(meta.summary.contains("Linear"));

    // Wire NAM into a custom preset and verify audio resolution + processing produces finite audio
    let mut preset = store.get_preset("builtin:electric-blues").unwrap();
    preset.id = String::new();
    preset.name = "NAM 测试音箱".into();
    preset.dsp.amp.mode = AmpMode::Nam;
    preset.dsp.amp.nam_asset_id = Some(meta.id.clone());
    let saved = store.save_preset(preset).unwrap();
    let resolved = store.resolve_preset_audio(&saved).unwrap();
    assert!(resolved.dsp_assets.nam.is_some());

    let mut pcm = vec![0.0_f32; 1024];
    for i in 0..512 {
        let s = (i as f32 * 0.06).sin() * 0.35;
        pcm[i * 2] = s;
        pcm[i * 2 + 1] = s;
    }
    let mut proc = stringnote_audio::ToneDspProcessor::new(
        48_000,
        resolved.category,
        false,
        &resolved.dsp,
        &resolved.dsp_assets,
        100.0,
    );
    proc.process_interleaved(&mut pcm);
    let peak = pcm.iter().fold(0.0_f32, |m, s| m.max(s.abs()));
    assert!(pcm.iter().all(|s| s.is_finite()));
    assert!(peak > 0.01, "NAM DSP chain should output audible signal, got {peak}");

    let _ = stringnote_audio::clear_registered_presets();
}

#[test]
fn tone_studio_live_loop_streams_audio_and_handles_live_dsp_stage1_and_ab_switches() {
    let _lock = TONE_STORE_TEST_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let _guard = StoreRegistryGuard;
    use super::studio::{StartStudioLoopParams, ToneStudioState, template_steps};
    use crate::backing::BackingState;
    use stringnote_audio::{AbMode, AudioOutput, SustainMode};

    let dir = tempfile::tempdir().unwrap();
    let store = ToneStore::load(dir.path(), false);
    let (audio, outputs) = AudioOutput::in_memory();
    let backing = BackingState::with_in_memory_audio(audio);
    let studio = ToneStudioState::default();

    let baseline = store.get_preset("builtin:classic-steel").unwrap();
    let mut draft = store.get_preset("builtin:steel-warm-fingerstyle").unwrap();
    let (steps, bpm) = template_steps("fingerstyle");

    studio
        .start_loop(
            &backing,
            &store,
            StartStudioLoopParams {
                steps,
                bpm,
                baseline,
                draft: draft.clone(),
                ab_mode: AbMode::DraftB,
                session: None,
            },
        )
        .expect("start live studio loop");

    let mut stream = outputs.try_recv().expect("in-memory audio stream created");
    let mut first_block = Vec::with_capacity(4096);
    for _ in 0..4096 {
        first_block.push(stream.next().unwrap_or(0.0));
    }
    assert!(first_block.iter().all(|s| s.is_finite()));
    assert!(first_block.iter().any(|s| s.abs() > 1e-4), "live studio loop must emit audible PCM");

    // Stage 2 fast DSP update (EQ + Reverb + IR swap)
    draft.dsp.eq.high_db = 3.5;
    draft.dsp.reverb.mix = 0.38;
    draft.dsp.cabinet_ir.asset_id = Some("builtin:ir-om".into());
    studio.update_dsp_live(&store, draft.clone(), true, Some(1), None).expect("live dsp update");

    // Switch A/B/Dry + pause/resume
    studio.set_ab_mode(AbMode::BaselineA, None).unwrap();
    studio.set_ab_mode(AbMode::DryBypass, None).unwrap();
    studio.set_ab_mode(AbMode::DraftB, None).unwrap();
    studio.set_paused(true, None).unwrap();
    studio.set_paused(false, None).unwrap();

    // Stage 1 debounced re-render (sustain mode + pick intensity)
    draft.performance.sustain_mode = SustainMode::StrictWritten;
    draft.performance.pick_intensity = 0.72;
    studio.update_stage1_live(&store, draft.clone(), Some(2), None).expect("live stage1 update");
    // P1-2: A stale draft_version (1 < 2) MUST be ignored cleanly without error or regression
    studio.update_dsp_live(&store, draft, false, Some(1), None).expect("stale version ignored");

    let mut after_block = Vec::with_capacity(4096);
    for _ in 0..4096 {
        after_block.push(stream.next().unwrap_or(0.0));
    }
    assert!(after_block.iter().all(|s| s.is_finite()));
    assert!(after_block.iter().any(|s| s.abs() > 1e-4));

    studio.stop();
    let _ = stringnote_audio::clear_registered_presets();
}

#[test]
fn p1_3_backend_concurrent_ir_load_and_eq_update_preserves_both() {
    let _lock = TONE_STORE_TEST_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let _guard = StoreRegistryGuard;
    use super::studio::{StartStudioLoopParams, ToneStudioState, template_steps};
    use crate::backing::BackingState;
    use stringnote_audio::{AbMode, AudioOutput};

    let dir = tempfile::tempdir().unwrap();
    let store = ToneStore::load(dir.path(), false);
    let ir_meta = store.import_ir_bytes("DistinctCab.wav", &sample_ir_wav()).unwrap();

    let mut base = store.get_preset("builtin:electric-clean").unwrap();
    base.dsp.cabinet_ir.asset_id = None;
    base.dsp.cabinet_ir.mix = 0.0;
    base.dsp.eq.low_db = 0.0;
    base.dsp.eq.high_db = 0.0;
    base.dsp.reverb.mix = 0.0;
    base.dsp.modulation.chorus_mix = 0.0;
    base.dsp.modulation.delay_mix = 0.0;

    // Draft v1: selects custom IR (assets_changed=true), EQ still 0 dB.
    let mut v1_ir_only = base.clone();
    v1_ir_only.dsp.cabinet_ir.asset_id = Some(ir_meta.id.clone());
    v1_ir_only.dsp.cabinet_ir.mix = 0.95;

    // Draft v2: keeps the new IR AND boosts EQ low=+6 / high=-6 (assets_changed=false).
    let mut v2_ir_plus_eq = v1_ir_only.clone();
    v2_ir_plus_eq.dsp.eq.low_db = 6.0;
    v2_ir_plus_eq.dsp.eq.high_db = -6.0;

    // Draft eq-only (no IR) to prove IR from v1 was NOT dropped.
    let mut eq_only_no_ir = base.clone();
    eq_only_no_ir.dsp.eq.low_db = 6.0;
    eq_only_no_ir.dsp.eq.high_db = -6.0;

    let render_case = |ops: &[(TonePresetSpec, bool, u64)]| -> Vec<f32> {
        let (audio, outputs) = AudioOutput::in_memory();
        let backing = BackingState::with_in_memory_audio(audio);
        let studio = ToneStudioState::default();
        let (steps, bpm) = template_steps("arpeggio");
        studio
            .start_loop(
                &backing,
                &store,
                StartStudioLoopParams {
                    steps,
                    bpm,
                    baseline: base.clone(),
                    draft: base.clone(),
                    ab_mode: AbMode::DraftB,
                    session: None,
                },
            )
            .unwrap();
        let mut stream = outputs.try_recv().unwrap();
        for (draft, assets_changed, ver) in ops {
            studio.update_dsp_live(&store, draft.clone(), *assets_changed, Some(*ver), None).unwrap();
        }
        // Skip first 2048 samples (> 10 ms crossfade) and capture 4096 steady-state samples
        for _ in 0..2048 {
            let _ = stream.next();
        }
        let captured: Vec<f32> = (0..4096).map(|_| stream.next().unwrap_or(0.0)).collect();
        studio.stop();
        captured
    };

    let rms_diff = |a: &[f32], b: &[f32]| -> f32 {
        let sum: f32 = a.iter().zip(b).map(|(x, y)| (x - y) * (x - y)).sum();
        (sum / a.len().max(1) as f32).sqrt()
    };

    // Out-of-order race: EQ-only v2 arrives FIRST, IR asset load v1 completes SECOND!
    let raced = render_case(&[
        (v2_ir_plus_eq.clone(), false, 2),
        (v1_ir_only.clone(), true, 1),
    ]);
    let expected_both = render_case(&[
        (v1_ir_only.clone(), true, 1),
        (v2_ir_plus_eq.clone(), false, 2),
    ]);
    let only_eq = render_case(&[(eq_only_no_ir, false, 1)]);
    let only_ir = render_case(&[(v1_ir_only, true, 1)]);

    assert!(
        rms_diff(&raced, &expected_both) < 1e-4,
        "P1-3: out-of-order (v2 EQ before v1 IR) must match in-order (IR + EQ), diff={}",
        rms_diff(&raced, &expected_both)
    );
    assert!(
        rms_diff(&raced, &only_eq) > 1e-3,
        "P1-3: v1 IR load must NOT be discarded by newer v2 EQ edit"
    );
    assert!(
        rms_diff(&raced, &only_ir) > 1e-3,
        "P1-3: completing v1 IR load must NOT roll back newer v2 EQ edit"
    );
}

#[test]
fn p1_4_quick_slot_replace_and_reset_never_overwrite_or_delete_user_tuned_preset() {
    let _lock = TONE_STORE_TEST_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let _guard = StoreRegistryGuard;

    let dir = tempfile::tempdir().unwrap();
    let slots = crate::soundfont_slots::SoundFontSlots::load(dir.path(), false);
    let store = ToneStore::load(dir.path(), false);

    let steel_bytes = include_bytes!("../../../../../assets/SoundFonts/guitar_acoustic.sf2");
    let nylon_bytes = include_bytes!("../../../../../assets/SoundFonts/guitar_nylon.sf2");

    // 1. User imports custom SF2 via Settings quick slot -> creates managed `usr-slot-steel`
    crate::soundfont_slots::install_soundfont_into_store(
        &slots,
        &store,
        "steel",
        "MySteel.sf2",
        steel_bytes,
    )
    .unwrap();
    let slot_preset = store.get_preset("usr-slot-steel").unwrap();
    assert_eq!(slot_preset.id, "usr-slot-steel");

    // 2. User edits EQ / Reverb / Performance in Tone Studio and saves (even passing `usr-slot-steel` ID)
    let mut tuned = slot_preset.clone();
    tuned.name = "我的精调外挂木吉他".into();
    tuned.dsp.eq.low_db = 5.0;
    tuned.dsp.reverb.mix = 0.48;
    tuned.performance.pick_intensity = 0.78;
    let saved = store.save_preset(tuned).unwrap();
    assert_ne!(
        saved.id, "usr-slot-steel",
        "P1-4: saving edits to quick-slot preset MUST fork into an independent user preset ID"
    );
    assert!(saved.id.starts_with("usr-"));
    store.set_category_default("steel", Some(saved.id.clone())).unwrap();

    // 3a. User returns to Settings and replaces Steel SF2 with another file -> tuned preset survives intact!
    crate::soundfont_slots::install_soundfont_into_store(
        &slots,
        &store,
        "steel",
        "OtherSteel.sf2",
        nylon_bytes,
    )
    .unwrap();
    let after_replace = store
        .get_preset(&saved.id)
        .expect("P1-4: Settings quick-slot replace must NOT overwrite user-saved preset");
    assert_eq!(after_replace.name, "我的精调外挂木吉他");
    assert!((after_replace.dsp.eq.low_db - 5.0).abs() < 1e-4);
    assert!((after_replace.dsp.reverb.mix - 0.48).abs() < 1e-4);
    assert!((after_replace.performance.pick_intensity - 0.78).abs() < 1e-4);

    // 3b. User clicks Reset in Settings -> restores built-in default while user-saved preset STILL survives!
    crate::soundfont_slots::reset_soundfont_in_store(&slots, &store, "steel").unwrap();
    let after_reset = store
        .get_preset(&saved.id)
        .expect("P1-4: Settings quick-slot reset must NOT delete user-saved preset");
    assert_eq!(after_reset.name, "我的精调外挂木吉他");
    assert!((after_reset.dsp.eq.low_db - 5.0).abs() < 1e-4);
    let resolved_default = stringnote_audio::resolve_guitar_tone(GuitarTone::Steel).unwrap();
    assert_eq!(resolved_default.preset_id, "builtin:steel-warm-fingerstyle");
}

#[test]
fn p1_1_live_external_sf2_switch_matches_fresh_restart_for_dry_and_wet() {
    let _lock = TONE_STORE_TEST_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let _guard = StoreRegistryGuard;
    use super::studio::{StartStudioLoopParams, ToneStudioState};
    use crate::backing::BackingState;
    use stringnote_audio::{AbMode, AudioOutput};
    use stringnote_score::{TabArticulation, TabPlaybackLink, TabPlaybackNote, TabPlaybackStep, TabStrike, TabStrumKind};

    let dir = tempfile::tempdir().unwrap();
    let store = ToneStore::load(dir.path(), false);

    let nylon_meta = store
        .import_sf2_bytes("ExtNylon.sf2", include_bytes!("../../../../../assets/SoundFonts/guitar_nylon.sf2"))
        .unwrap();
    let elec_meta = store
        .import_sf2_bytes("ExtElec.sf2", include_bytes!("../../../../../assets/SoundFonts/guitar_electric_clean.sf2"))
        .unwrap();

    let classic_od = store.get_preset("builtin:classic-overdrive").unwrap();
    assert!(classic_od.dsp.legacy_classic);

    let mut ext_nylon = classic_od.clone();
    ext_nylon.source.kind = "external".into();
    ext_nylon.source.asset_id = nylon_meta.id;
    ext_nylon.source.asset_sha256 = Some(nylon_meta.sha256);
    ext_nylon.source.bank = 0;
    ext_nylon.source.program = 24;

    // Identical underlying samples to builtin classic-overdrive, differing ONLY in builtin -> external identity
    let mut ext_same_pcm = classic_od.clone();
    ext_same_pcm.source.kind = "external".into();
    ext_same_pcm.source.asset_id = elec_meta.id;
    ext_same_pcm.source.asset_sha256 = Some(elec_meta.sha256);
    ext_same_pcm.source.bank = 0;
    ext_same_pcm.source.program = 0;

    let single_note_step = TabPlaybackStep {
        bar: 0,
        visit: 0,
        columns: (0.0, 1.0),
        quarter_beats: 1.0,
        notes: vec![TabPlaybackNote {
            string: 2,
            pitch: 60,
            link_to_next: TabPlaybackLink::None,
            pitch_effect: None,
            grace: None,
            articulation: TabArticulation::Normal,
            fret: Some(5),
        }],
        strum_interval_ms: 0,
        strum_kind: TabStrumKind::None,
        accent: false,
        palm_mute: false,
        let_ring: false,
        is_rest: false,
        strike: TabStrike::None,
        dead_strings: 0,
    };

    let measure_rms = |samples: &[f32]| -> f32 {
        let s: f32 = samples.iter().map(|x| x * x).sum();
        (s / samples.len().max(1) as f32).sqrt()
    };
    let db_diff = |a: f32, b: f32| -> f32 { 20.0 * (a.max(1e-9) / b.max(1e-9)).log10() };

    let run_pair = |target: &TonePresetSpec, mode: AbMode, label: &str| {
        // Compute exact loop cycle length (in interleaved samples) so periodic RMS is phase-invariant
        let res_target = store.resolve_preset_audio(target).unwrap();
        let target_dry = stringnote_audio::render_tab_dry_pcm(
            [single_note_step.clone()],
            120.0,
            &res_target.bank,
            res_target.bank_number,
            res_target.patch_number,
            res_target.performance,
            res_target.dsp.legacy_classic,
        )
        .unwrap();
        let cycle_samples = target_dry.len();

        // 1. Live-switched session: start on builtin classic-overdrive, then switch live via Stage 1
        let (audio_live, out_live) = AudioOutput::in_memory();
        let backing_live = BackingState::with_in_memory_audio(audio_live);
        let studio_live = ToneStudioState::default();
        studio_live
            .start_loop(
                &backing_live,
                &store,
                StartStudioLoopParams {
                    steps: vec![single_note_step.clone()],
                    bpm: 120.0,
                    baseline: classic_od.clone(),
                    draft: classic_od.clone(),
                    ab_mode: mode,
                    session: Some(super::studio::StudioSessionKey { client_id: "c-live".into(), seq: 1 }),
                },
            )
            .unwrap();
        let mut s_live = out_live.try_recv().unwrap();
        for _ in 0..512 {
            let _ = s_live.next();
        }
        let live_key = super::studio::StudioSessionKey { client_id: "c-live".into(), seq: 1 };
        studio_live.update_stage1_live(&store, target.clone(), Some(1), Some(&live_key)).unwrap();
        // Settle past 480-frame crossfade + reflection decay
        for _ in 0..8192 {
            let _ = s_live.next();
        }
        let live_buf: Vec<f32> = (0..cycle_samples).map(|_| s_live.next().unwrap_or(0.0)).collect();
        studio_live.stop();

        // 2. Freshly restarted session with the exact target preset
        let (audio_fresh, out_fresh) = AudioOutput::in_memory();
        let backing_fresh = BackingState::with_in_memory_audio(audio_fresh);
        let studio_fresh = ToneStudioState::default();
        studio_fresh
            .start_loop(
                &backing_fresh,
                &store,
                StartStudioLoopParams {
                    steps: vec![single_note_step.clone()],
                    bpm: 120.0,
                    baseline: classic_od.clone(),
                    draft: target.clone(),
                    ab_mode: mode,
                    session: Some(super::studio::StudioSessionKey { client_id: "c-fresh".into(), seq: 1 }),
                },
            )
            .unwrap();
        let mut s_fresh = out_fresh.try_recv().unwrap();
        for _ in 0..8192 {
            let _ = s_fresh.next();
        }
        let fresh_buf: Vec<f32> = (0..cycle_samples).map(|_| s_fresh.next().unwrap_or(0.0)).collect();
        studio_fresh.stop();

        let rms_live = measure_rms(&live_buf);
        let rms_fresh = measure_rms(&fresh_buf);
        assert!(rms_live > 1e-3 && rms_fresh > 1e-3, "{label}: audio must be audible");
        let diff_db = db_diff(rms_live, rms_fresh).abs();
        assert!(
            diff_db < 0.05,
            "P1-1 ({label}): live SF2 switch diverged from fresh restart by {diff_db:.3} dB (live={rms_live:.5}, fresh={rms_fresh:.5})"
        );
    };

    run_pair(&ext_nylon, AbMode::DryBypass, "classic-overdrive -> external nylon (DryBypass)");
    run_pair(&ext_nylon, AbMode::DraftB, "classic-overdrive -> external nylon (DraftB)");
    run_pair(&ext_same_pcm, AbMode::DraftB, "classic-overdrive -> external identical PCM (DraftB)");
}

#[test]
fn p1_2_stale_session_stop_and_late_start_cannot_stop_new_session() {
    let _lock = TONE_STORE_TEST_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let _guard = StoreRegistryGuard;
    use super::studio::{StartStudioLoopParams, StudioSessionKey, ToneStudioState, template_steps};
    use crate::backing::BackingState;
    use stringnote_audio::{AbMode, AudioOutput};

    let dir = tempfile::tempdir().unwrap();
    let store = ToneStore::load(dir.path(), false);
    let (audio, _outputs) = AudioOutput::in_memory();
    let backing = BackingState::with_in_memory_audio(audio);
    let studio = ToneStudioState::default();

    let steel = store.get_preset("builtin:steel-warm-fingerstyle").unwrap();
    let nylon = store.get_preset("builtin:nylon-warm").unwrap();
    let (steps, bpm) = template_steps("arpeggio");
    let key_a1 = StudioSessionKey { client_id: "panel-a".into(), seq: 1 };
    let key_b1 = StudioSessionKey { client_id: "panel-b".into(), seq: 1 };

    // 1. Open Studio #1 and start steel (panel-a, seq 1)
    studio
        .start_loop(
            &backing,
            &store,
            StartStudioLoopParams {
                steps: steps.clone(),
                bpm,
                baseline: steel.clone(),
                draft: steel.clone(),
                ab_mode: AbMode::DraftB,
                session: Some(key_a1.clone()),
            },
        )
        .unwrap();
    assert_eq!(studio.active_session().as_ref(), Some(&key_a1));

    // 2. Close Studio #1 -> scoped stop(panel-a, 1)
    studio.stop_and_release_session(&backing, Some(&key_a1));
    assert!(!studio.is_active());

    // 3. Reopen Studio #2 and start nylon (panel-b, seq 1)
    studio
        .start_loop(
            &backing,
            &store,
            StartStudioLoopParams {
                steps: steps.clone(),
                bpm,
                baseline: nylon.clone(),
                draft: nylon.clone(),
                ab_mode: AbMode::DraftB,
                session: Some(key_b1.clone()),
            },
        )
        .unwrap();
    assert!(studio.is_active());
    assert_eq!(studio.active_session().as_ref(), Some(&key_b1));

    // 4. Stale requests from Studio #1 MUST be no-ops and NEVER touch panel-b!
    studio.stop_and_release_session(&backing, Some(&key_a1));
    studio.set_paused(true, Some(&key_a1)).unwrap();
    studio.set_ab_mode(AbMode::BaselineA, Some(&key_a1)).unwrap();
    studio.update_dsp_live(&store, steel.clone(), false, Some(99), Some(&key_a1)).unwrap();
    studio
        .start_loop(
            &backing,
            &store,
            StartStudioLoopParams {
                steps,
                bpm,
                baseline: steel.clone(),
                draft: steel,
                ab_mode: AbMode::DraftB,
                session: Some(key_a1),
            },
        )
        .unwrap();

    assert!(studio.is_active(), "stale panel-a must NEVER stop active panel-b");
    assert_eq!(studio.active_session().as_ref(), Some(&key_b1));

    // 5. Stopping panel-b with matching key cleanly stops playback
    studio.stop_and_release_session(&backing, Some(&key_b1));
    assert!(!studio.is_active());
}

#[test]
fn p1_1_stop_during_inflight_switch_halts_old_session_and_rejects_pending_start() {
    let _lock = TONE_STORE_TEST_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let _guard = StoreRegistryGuard;
    use super::studio::{StartStudioLoopParams, StudioSessionKey, ToneStudioState, template_steps};
    use crate::backing::BackingState;
    use stringnote_audio::{AbMode, AudioOutput};

    let dir = tempfile::tempdir().unwrap();
    let store = ToneStore::load(dir.path(), false);
    let (audio, outputs) = AudioOutput::in_memory();
    let backing = BackingState::with_in_memory_audio(audio);
    let studio = ToneStudioState::default();

    let steel = store.get_preset("builtin:steel-warm-fingerstyle").unwrap();
    let nylon = store.get_preset("builtin:nylon-warm").unwrap();
    let (steps, bpm) = template_steps("arpeggio");
    let seq1 = StudioSessionKey { client_id: "panel-switch".into(), seq: 1 };
    let seq2 = StudioSessionKey { client_id: "panel-switch".into(), seq: 2 };
    let seq3 = StudioSessionKey { client_id: "panel-switch".into(), seq: 3 };

    // 1. Playing steel on (panel-switch, seq 1)
    studio
        .start_loop(
            &backing,
            &store,
            StartStudioLoopParams {
                steps: steps.clone(),
                bpm,
                baseline: steel.clone(),
                draft: steel.clone(),
                ab_mode: AbMode::DraftB,
                session: Some(seq1.clone()),
            },
        )
        .unwrap();
    let mut stream1 = outputs.try_recv().unwrap();
    let peak_before = (0..2048).map(|_| stream1.next().unwrap_or(0.0).abs()).fold(0.0_f32, f32::max);
    assert!(peak_before > 0.01, "session 1 should be audible before stop");

    // 2. User switches to nylon (seq 2, still in flight before Rust lock!), then clicks Stop -> stop(seq 2).
    studio.stop_and_release_session(&backing, Some(&seq2));
    assert!(!studio.is_active(), "P1-1: stop(seq 2) MUST halt still-active owner seq 1 from same controller");
    // Drain one Rodio 5 ms control quantum (480 stereo samples), then confirm stream 1 is completely silent.
    for _ in 0..1024 {
        let _ = stream1.next();
    }
    let peak_after = (0..2048).map(|_| stream1.next().unwrap_or(0.0).abs()).fold(0.0_f32, f32::max);
    assert!(peak_after < 1e-6, "P1-1: old stream 1 must be completely silent after stop, got peak={peak_after}");

    // 3. Cancelled seq 2 arrives late -> MUST be rejected cleanly!
    studio
        .start_loop(
            &backing,
            &store,
            StartStudioLoopParams {
                steps: steps.clone(),
                bpm,
                baseline: nylon.clone(),
                draft: nylon.clone(),
                ab_mode: AbMode::DraftB,
                session: Some(seq2),
            },
        )
        .unwrap();
    assert!(!studio.is_active(), "P1-1: late cancelled seq 2 must not restart playback");

    // 4. Subsequent fresh Play on the same panel (seq 3 > 2) starts cleanly!
    studio
        .start_loop(
            &backing,
            &store,
            StartStudioLoopParams {
                steps,
                bpm,
                baseline: nylon.clone(),
                draft: nylon,
                ab_mode: AbMode::DraftB,
                session: Some(seq3.clone()),
            },
        )
        .unwrap();
    assert!(studio.is_active());
    assert_eq!(studio.active_session().as_ref(), Some(&seq3));
    studio.stop();
}

#[test]
fn p1_2_out_of_order_eq_before_sf2_switch_preserves_both_sf2_and_eq() {
    let _lock = TONE_STORE_TEST_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let _guard = StoreRegistryGuard;
    use super::studio::{StartStudioLoopParams, StudioSessionKey, ToneStudioState, template_steps};
    use crate::backing::BackingState;
    use stringnote_audio::{AbMode, AudioOutput};

    let dir = tempfile::tempdir().unwrap();
    let store = ToneStore::load(dir.path(), false);
    let nylon_meta = store
        .import_sf2_bytes("RaceNylon.sf2", include_bytes!("../../../../../assets/SoundFonts/guitar_nylon.sf2"))
        .unwrap();

    let mut base = store.get_preset("builtin:steel-warm-fingerstyle").unwrap();
    base.dsp.eq.low_db = 0.0;
    base.dsp.eq.high_db = 0.0;
    base.dsp.reverb.mix = 0.0;
    base.dsp.cabinet_ir.asset_id = None;
    base.dsp.cabinet_ir.mix = 0.0;

    // V1: Switch SF2 to external nylon (EQ still 0 dB)
    let mut v1_sf2 = base.clone();
    v1_sf2.source.kind = "external".into();
    v1_sf2.source.asset_id = nylon_meta.id;
    v1_sf2.source.asset_sha256 = Some(nylon_meta.sha256);
    v1_sf2.source.bank = 0;
    v1_sf2.source.program = 24;

    // V2: Boost EQ low=+6 / high=-6 on top of external nylon
    let mut v2_sf2_eq = v1_sf2.clone();
    v2_sf2_eq.dsp.eq.low_db = 6.0;
    v2_sf2_eq.dsp.eq.high_db = -6.0;

    // Control: old builtin SF2 with only EQ +6/-6 (if V1 SF2 were wrongly dropped!)
    let mut builtin_only_eq = base.clone();
    builtin_only_eq.dsp.eq.low_db = 6.0;
    builtin_only_eq.dsp.eq.high_db = -6.0;

    enum Op {
        Stage1(TonePresetSpec, u64),
        Dsp(TonePresetSpec, u64),
    }

    let run = |ops: &[Op]| -> Vec<f32> {
        let (audio, outputs) = AudioOutput::in_memory();
        let backing = BackingState::with_in_memory_audio(audio);
        let studio = ToneStudioState::default();
        let (steps, bpm) = template_steps("arpeggio");
        let key = StudioSessionKey { client_id: "sf2-race".into(), seq: 1 };
        studio
            .start_loop(
                &backing,
                &store,
                StartStudioLoopParams {
                    steps,
                    bpm,
                    baseline: base.clone(),
                    draft: base.clone(),
                    ab_mode: AbMode::DraftB,
                    session: Some(key.clone()),
                },
            )
            .unwrap();
        let mut stream = outputs.try_recv().unwrap();
        for op in ops {
            match op {
                Op::Stage1(d, v) => studio.update_stage1_live(&store, d.clone(), Some(*v), Some(&key)).unwrap(),
                Op::Dsp(d, v) => studio.update_dsp_live(&store, d.clone(), false, Some(*v), Some(&key)).unwrap(),
            }
        }
        // Skip past crossfade & filter settle, then capture steady window
        for _ in 0..4096 {
            let _ = stream.next();
        }
        let buf: Vec<f32> = (0..8192).map(|_| stream.next().unwrap_or(0.0)).collect();
        studio.stop();
        buf
    };

    let rms_diff = |a: &[f32], b: &[f32]| -> f32 {
        let sum: f32 = a.iter().zip(b).map(|(x, y)| (x - y) * (x - y)).sum();
        (sum / a.len().max(1) as f32).sqrt()
    };

    let in_order = run(&[Op::Stage1(v1_sf2.clone(), 1), Op::Dsp(v2_sf2_eq.clone(), 2)]);
    let out_of_order = run(&[Op::Dsp(v2_sf2_eq, 2), Op::Stage1(v1_sf2.clone(), 1)]);
    let only_builtin_eq = run(&[Op::Dsp(builtin_only_eq, 1)]);
    let only_sf2_eq0 = run(&[Op::Stage1(v1_sf2, 1)]);

    assert!(
        rms_diff(&out_of_order, &in_order) < 1e-4,
        "P1-2: out-of-order (V2 EQ -> V1 SF2) must match in-order (V1 SF2 -> V2 EQ), diff={}",
        rms_diff(&out_of_order, &in_order)
    );
    assert!(
        rms_diff(&out_of_order, &only_builtin_eq) > 1e-2,
        "P1-2: external SF2 switch MUST NOT be dropped when V2 EQ arrives first"
    );
    assert!(
        rms_diff(&out_of_order, &only_sf2_eq0) > 1e-3,
        "P1-2: V2 EQ adjustment MUST NOT be rolled back when V1 SF2 completes second"
    );
}

#[test]
fn p2_1_fresh_client_after_webview_reload_starts_cleanly_at_seq_1() {
    let _lock = TONE_STORE_TEST_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let _guard = StoreRegistryGuard;
    use super::studio::{StartStudioLoopParams, StudioSessionKey, ToneStudioState, template_steps};
    use crate::backing::BackingState;
    use stringnote_audio::{AbMode, AudioOutput};

    let dir = tempfile::tempdir().unwrap();
    let store = ToneStore::load(dir.path(), false);
    let (audio, outputs) = AudioOutput::in_memory();
    let backing = BackingState::with_in_memory_audio(audio);
    let studio = ToneStudioState::default();

    let steel = store.get_preset("builtin:steel-warm-fingerstyle").unwrap();
    let nylon = store.get_preset("builtin:nylon-warm").unwrap();
    let (steps, bpm) = template_steps("arpeggio");

    // 1. Prior WebView instance runs up to seq 4
    let old_key = StudioSessionKey { client_id: "webview-before-reload".into(), seq: 4 };
    studio
        .start_loop(
            &backing,
            &store,
            StartStudioLoopParams {
                steps: steps.clone(),
                bpm,
                baseline: steel.clone(),
                draft: steel,
                ab_mode: AbMode::DraftB,
                session: Some(old_key.clone()),
            },
        )
        .unwrap();
    let _old_stream = outputs.try_recv().unwrap();
    studio.stop_and_release_session(&backing, Some(&old_key));
    assert!(!studio.is_active());

    // 2. WebView reloads -> brand-new clientId starts from seq = 1!
    let reloaded_key = StudioSessionKey { client_id: "webview-after-reload".into(), seq: 1 };
    studio
        .start_loop(
            &backing,
            &store,
            StartStudioLoopParams {
                steps,
                bpm,
                baseline: nylon.clone(),
                draft: nylon,
                ab_mode: AbMode::DraftB,
                session: Some(reloaded_key.clone()),
            },
        )
        .unwrap();
    assert!(studio.is_active(), "P2-1: reloaded WebView starting at seq=1 must create active playback");
    assert_eq!(studio.active_session().as_ref(), Some(&reloaded_key));
    let mut new_stream = outputs.try_recv().expect("P2-1: reloaded session must open live audio stream");
    let peak = (0..2048).map(|_| new_stream.next().unwrap_or(0.0).abs()).fold(0.0_f32, f32::max);
    assert!(peak > 0.01, "P2-1: reloaded session must output audible audio, got peak={peak}");
    studio.stop();
}

#[test]
fn a1_concurrent_sf2_and_eq_with_barrier_preserves_calibrated_loudness() {
    use super::studio::{StartStudioLoopParams, StudioSessionKey, ToneStudioState, template_steps};
    use crate::backing::BackingState;
    use std::sync::{Arc, Barrier};
    use stringnote_audio::{AbMode, AudioOutput, k_weighted_rms};

    let _lock = TONE_STORE_TEST_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let _guard = StoreRegistryGuard;

    let dir = tempfile::tempdir().unwrap();
    let store = ToneStore::load(dir.path(), false);
    let nylon_meta = store
        .import_sf2_bytes("BarrierNylon.sf2", include_bytes!("../../../../../assets/SoundFonts/guitar_nylon.sf2"))
        .unwrap();

    // Classic-overdrive -> external nylon switch has large dry/wet gain contrast (repro of -4.08/-6.69 dB bug)
    let mut base = store.get_preset("builtin:steel-warm-fingerstyle").unwrap();
    base.dsp.reverb.mix = 0.0;
    base.dsp.cabinet_ir.asset_id = None;
    base.dsp.cabinet_ir.mix = 0.0;
    base.dsp.eq.low_db = 0.0;
    base.dsp.eq.high_db = 0.0;

    let mut v1_sf2 = base.clone();
    v1_sf2.source.kind = "external".into();
    v1_sf2.source.asset_id = nylon_meta.id.clone();
    v1_sf2.source.asset_sha256 = Some(nylon_meta.sha256.clone());
    v1_sf2.source.bank = 0;
    v1_sf2.source.program = 24;

    let mut v2_eq = v1_sf2.clone();
    v2_eq.dsp.eq.low_db = 6.0;
    v2_eq.dsp.eq.high_db = -5.0;

    let chord_step = stringnote_score::chord_audition_step(
        [None, Some(3), Some(2), Some(0), Some(1), Some(0)],
        "",
    )
    .unwrap();
    let (arp_steps, arp_bpm) = template_steps("arpeggio");

    for (label, steps, bpm) in [
        ("chord", vec![chord_step], 110.0),
        ("arpeggio", arp_steps, arp_bpm),
    ] {
        // Sequential reference: V1 SF2 -> V2 EQ
        let ref_rms = {
            let (audio, outputs) = AudioOutput::in_memory();
            let backing = BackingState::with_in_memory_audio(audio);
            let studio = ToneStudioState::default();
            let key = StudioSessionKey { client_id: "a1-ref".into(), seq: 1 };
            studio
                .start_loop(
                    &backing,
                    &store,
                    StartStudioLoopParams {
                        steps: steps.clone(),
                        bpm,
                        baseline: base.clone(),
                        draft: base.clone(),
                        ab_mode: AbMode::DraftB,
                        session: Some(key.clone()),
                    },
                )
                .unwrap();
            let mut stream = outputs.try_recv().unwrap();
            studio.update_stage1_live(&store, v1_sf2.clone(), Some(1), Some(&key)).unwrap();
            studio.update_dsp_live(&store, v2_eq.clone(), false, Some(2), Some(&key)).unwrap();
            for _ in 0..4096 {
                let _ = stream.next();
            }
            let samples: Vec<f32> = (0..16_384).map(|_| stream.next().unwrap_or(0.0)).collect();
            studio.stop();
            k_weighted_rms(&samples)
        };

        // Interleaving 1: T2(EQ v2) enters Lock 1 during T1(SF2 v1) render (reads old dry_gen=0),
        // then waits at before_recheck until T1 commits (committed_dry_gen=1).
        // Interleaving 2: T2(EQ v2) completes Lock 2 BEFORE T1 commits (captures stale gain & key (2,0,0)),
        // then is preempted at before_audio_commit until AFTER T1 commits key (2,1,0)!
        for preempt_after_lock2 in [false, true] {
            let (audio, outputs) = AudioOutput::in_memory();
            let backing = BackingState::with_in_memory_audio(audio);
            let studio = Arc::new(ToneStudioState::default());
            let key = StudioSessionKey { client_id: "a1-race".into(), seq: 1 };
            studio
                .start_loop(
                    &backing,
                    &store,
                    StartStudioLoopParams {
                        steps: steps.clone(),
                        bpm,
                        baseline: base.clone(),
                        draft: base.clone(),
                        ab_mode: AbMode::DraftB,
                        session: Some(key.clone()),
                    },
                )
                .unwrap();
            let mut stream = outputs.try_recv().unwrap();

            let b_stage1_started = Arc::new(Barrier::new(2));
            let b_t2_ready = Arc::new(Barrier::new(2));
            let b_t1_done = Arc::new(Barrier::new(2));

            let s1 = Arc::clone(&studio);
            let st1 = store.clone();
            let d1 = v1_sf2.clone();
            let k1 = key.clone();
            let bs1 = Arc::clone(&b_stage1_started);
            let bt1 = Arc::clone(&b_t2_ready);
            let bd1 = Arc::clone(&b_t1_done);
            let t1 = std::thread::spawn(move || {
                s1.update_stage1_live_with_hook(&st1, d1, Some(1), Some(&k1), || {
                    bs1.wait(); // T1 is now mid-Stage1 render
                    bt1.wait(); // Wait until T2 has entered Lock 1 (and Lock 2 if preempt_after_lock2)
                })
                .unwrap();
                bd1.wait(); // T1 finished commit_stage1_b with key=(2,1,0)
            });

            let s2 = Arc::clone(&studio);
            let st2 = store.clone();
            let d2 = v2_eq.clone();
            let k2 = key.clone();
            let bs2 = Arc::clone(&b_stage1_started);
            let bt2 = Arc::clone(&b_t2_ready);
            let bd2 = Arc::clone(&b_t1_done);
            let t2 = std::thread::spawn(move || {
                bs2.wait(); // Ensure T1 already holds stage1_gen=1 before T2 enters Lock 1
                if preempt_after_lock2 {
                    s2.update_dsp_live_with_hooks(
                        &st2,
                        d2,
                        false,
                        Some(2),
                        Some(&k2),
                        || {},
                        || {
                            bt2.wait(); // Release T1 while T2 is preempted right before audio commit!
                            bd2.wait(); // Resume AFTER T1 already submitted (2, 1, 0)!
                        },
                    )
                    .unwrap();
                } else {
                    s2.update_dsp_live_with_hooks(
                        &st2,
                        d2,
                        false,
                        Some(2),
                        Some(&k2),
                        || {
                            bt2.wait(); // Release T1 while T2 holds stale gain(old_dry, v2)
                            bd2.wait(); // Re-enter Lock 2 AFTER T1 committed dry_gen=1
                        },
                        || {},
                    )
                    .unwrap();
                }
            });

            t1.join().unwrap();
            t2.join().unwrap();

            for _ in 0..4096 {
                let _ = stream.next();
            }
            let samples: Vec<f32> = (0..16_384).map(|_| stream.next().unwrap_or(0.0)).collect();
            studio.stop();

            let race_rms = k_weighted_rms(&samples);
            let diff_db = (20.0 * (race_rms / ref_rms.max(1e-6)).log10()).abs();
            assert!(
                diff_db < 0.05,
                "A1 ({label}, preempt_after_lock2={preempt_after_lock2}): loudness diverged by {diff_db:.3} dB (ref={ref_rms:.5}, race={race_rms:.5})"
            );
        }
    }
}

#[test]
fn a2_superseded_old_client_higher_seq_cannot_hijack_new_client() {
    use super::studio::{StartStudioLoopParams, StudioSessionKey, ToneStudioState, template_steps};
    use crate::backing::BackingState;
    use stringnote_audio::{AbMode, AudioOutput};

    let _lock = TONE_STORE_TEST_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let _guard = StoreRegistryGuard;

    let dir = tempfile::tempdir().unwrap();
    let store = ToneStore::load(dir.path(), false);
    let (audio, outputs) = AudioOutput::in_memory();
    let backing = BackingState::with_in_memory_audio(audio);
    let studio = ToneStudioState::default();
    let steel = store.get_preset("builtin:steel-warm-fingerstyle").unwrap();
    let nylon = store.get_preset("builtin:nylon-warm").unwrap();
    let (steps, bpm) = template_steps("arpeggio");

    // 1. Old client A starts up to seq 5
    let key_a5 = StudioSessionKey { client_id: "old-webview-A".into(), seq: 5 };
    studio
        .start_loop(
            &backing,
            &store,
            StartStudioLoopParams {
                steps: steps.clone(),
                bpm,
                baseline: steel.clone(),
                draft: steel.clone(),
                ab_mode: AbMode::DraftB,
                session: Some(key_a5),
            },
        )
        .unwrap();
    let _stream_a = outputs.try_recv().unwrap();

    // 2. Reloaded client B takes over at seq 1
    let key_b1 = StudioSessionKey { client_id: "new-webview-B".into(), seq: 1 };
    studio
        .start_loop(
            &backing,
            &store,
            StartStudioLoopParams {
                steps: steps.clone(),
                bpm,
                baseline: nylon.clone(),
                draft: nylon,
                ab_mode: AbMode::DraftB,
                session: Some(key_b1.clone()),
            },
        )
        .unwrap();
    let mut stream_b = outputs.try_recv().unwrap();

    // 3. Delayed start(A, seq=6) arrives WITHOUT prior cancel -> MUST be rejected (client_epoch < active)!
    let key_a6 = StudioSessionKey { client_id: "old-webview-A".into(), seq: 6 };
    studio
        .start_loop(
            &backing,
            &store,
            StartStudioLoopParams {
                steps,
                bpm,
                baseline: steel.clone(),
                draft: steel,
                ab_mode: AbMode::DraftB,
                session: Some(key_a6.clone()),
            },
        )
        .unwrap();
    assert!(outputs.try_recv().is_err(), "A2: superseded client A(6) must not open a new audio stream");
    assert_eq!(studio.active_session().as_ref(), Some(&key_b1));

    // 4. Subsequent delayed stop(A, seq=6) arrives -> MUST NOT stop B!
    studio.stop_and_release_session(&backing, Some(&key_a6));
    assert!(studio.is_active(), "A2: superseded client A stop must not stop active client B");
    assert_eq!(studio.active_session().as_ref(), Some(&key_b1));
    for _ in 0..1024 {
        let _ = stream_b.next();
    }
    let peak = (0..2048).map(|_| stream_b.next().unwrap_or(0.0).abs()).fold(0.0_f32, f32::max);
    assert!(peak > 0.01, "A2: client B stream must remain audible, got peak={peak}");
    studio.stop();
}

#[test]
fn a3_backing_reset_preserves_tone_studio_stopper_across_song_switches() {
    use super::studio::{StartStudioLoopParams, ToneStudioState, template_steps};
    use crate::backing::{BackingState, coordinator::InterruptionKind};
    use stringnote_audio::{AbMode, AudioOutput};

    let _lock = TONE_STORE_TEST_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let _guard = StoreRegistryGuard;

    let dir = tempfile::tempdir().unwrap();
    let store = ToneStore::load(dir.path(), false);
    let (audio, _outputs) = AudioOutput::in_memory();
    let backing = BackingState::with_in_memory_audio(audio);
    let studio = ToneStudioState::default();
    let steel = store.get_preset("builtin:steel-warm-fingerstyle").unwrap();
    let (steps, bpm) = template_steps("arpeggio");

    backing.activate_with_seq("score-1".into(), None, None, Some(1)).unwrap();
    studio
        .start_loop(
            &backing,
            &store,
            StartStudioLoopParams {
                steps: steps.clone(),
                bpm,
                baseline: steel.clone(),
                draft: steel.clone(),
                ab_mode: AbMode::DraftB,
                session: None,
            },
        )
        .unwrap();
    assert!(studio.is_active());

    // Switching songs / deleting a score invokes `Backing::reset_for_with_cache`:
    // MUST preserve `tone_studio_stopper` so host audio events can still stop Tone Studio!
    backing.activate_with_seq("score-2".into(), None, None, Some(2)).unwrap();
    backing.clear_if_score("score-2").unwrap();
    assert!(studio.is_active(), "song switch alone does not kill Tone Studio while still tuning");

    backing.handle_android_interruption(InterruptionKind::BackgroundStop).unwrap();
    assert!(
        !studio.is_active(),
        "A3: Tone Studio stopper must survive Backing::reset_for_with_cache and stop playback on interruption"
    );

    // Also verify `clear_for_library_restore` stops Tone Studio cleanly after another song switch
    studio
        .start_loop(
            &backing,
            &store,
            StartStudioLoopParams {
                steps,
                bpm,
                baseline: steel.clone(),
                draft: steel,
                ab_mode: AbMode::DraftB,
                session: None,
            },
        )
        .unwrap();
    backing.replace(Some("score-3".into()), None, None).unwrap();
    backing.clear_for_library_restore(Some(3)).unwrap();
    assert!(!studio.is_active(), "A3: library restore must still halt Tone Studio after replace()");
}

#[test]
fn c1_and_a5_delete_asset_rebinds_user_preset_in_place_and_cleans_quick_slot() {
    let _lock = TONE_STORE_TEST_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let _guard = StoreRegistryGuard;

    let dir = tempfile::tempdir().unwrap();
    let slots = crate::soundfont_slots::SoundFontSlots::load(dir.path(), false);
    let store = ToneStore::load(dir.path(), false);
    let nylon_bytes = include_bytes!("../../../../../assets/SoundFonts/guitar_nylon.sf2");

    // 1. Install SF2 via Settings quick slot (`usr-slot-steel`)
    crate::soundfont_slots::install_soundfont_into_store(&slots, &store, "steel", "SlotSteel.sf2", nylon_bytes)
        .unwrap();
    let asset = store.catalog().unwrap().assets.into_iter().next().unwrap();

    // 2. Also bind the SAME SF2 asset in an independent user preset
    let mut custom = store.get_preset("builtin:steel-warm-fingerstyle").unwrap();
    custom.id = String::new();
    custom.name = "我的木吉他预设".into();
    custom.source.kind = "external".into();
    custom.source.asset_id = asset.id.clone();
    custom.source.asset_sha256 = Some(asset.sha256.clone());
    custom.source.program = 24;
    let saved_custom = store.save_preset(custom).unwrap();
    let custom_id = saved_custom.id.clone();

    // 3. Delete asset with rebind_to_builtin=true
    let res = store.delete_asset(&asset.id, true).unwrap();
    assert!(res.deleted);

    let catalog = store.catalog().unwrap();
    assert!(catalog.assets.is_empty(), "asset must be removed from catalog");
    assert!(
        !catalog.presets.iter().any(|p| p.id == "usr-slot-steel"),
        "C1: deleting quick-slot SF2 must remove usr-slot-steel instead of leaving a dangling slot"
    );
    assert_eq!(
        catalog.category_defaults.get("steel").map(String::as_str),
        Some("builtin:steel-warm-fingerstyle"),
        "C1: steel default must revert to built-in default"
    );
    let user_presets: Vec<_> = catalog.presets.iter().filter(|p| !p.builtin).collect();
    assert_eq!(
        user_presets.len(),
        1,
        "C1: must NEVER fork a zombie duplicate preset; expected only {custom_id}, got {:?}",
        user_presets.iter().map(|p| &p.id).collect::<Vec<_>>()
    );
    assert_eq!(user_presets[0].id, custom_id, "C1: user preset must be rebound in place with same ID");
    assert_eq!(user_presets[0].source.kind, "builtin");
    assert_eq!(user_presets[0].source.asset_id, "builtin:steel");

    // A5: loading deleted asset returns Err and cannot resurrect cache entries
    assert!(store.load_sf2_asset(&asset.id).is_err());
}

#[test]
fn c2_corrupt_pack_leaves_zero_orphan_assets_and_enforces_real_size() {
    use std::io::{Cursor, Write};
    use zip::{CompressionMethod, ZipWriter, write::SimpleFileOptions};

    let _lock = TONE_STORE_TEST_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let _guard = StoreRegistryGuard;

    let dir = tempfile::tempdir().unwrap();
    let store = ToneStore::load(dir.path(), false);
    let valid_sf2 = include_bytes!("../../../../../assets/SoundFonts/guitar_nylon.sf2");
    let preset = store.get_preset("builtin:steel-warm-fingerstyle").unwrap();

    // Build pack with VALID SF2 + CORRUPT cabinet WAV IR
    let manifest = super::pack::TonePackManifest {
        schema_version: 1,
        min_engine_version: "2.2.0".into(),
        name: "Corrupt IR Pack".into(),
        author: "test".into(),
        includes_sf2: true,
        includes_ir: true,
        includes_nam: false,
        sf2_name: Some("Valid.sf2".into()),
        ir_name: Some("Broken.wav".into()),
        nam_name: None,
    };
    let mut cur = Cursor::new(Vec::new());
    {
        let mut zip = ZipWriter::new(&mut cur);
        let opts = SimpleFileOptions::default().compression_method(CompressionMethod::Deflated);
        zip.start_file("manifest.json", opts).unwrap();
        zip.write_all(&serde_json::to_vec(&manifest).unwrap()).unwrap();
        zip.start_file("preset.json", opts).unwrap();
        zip.write_all(&serde_json::to_vec(&preset).unwrap()).unwrap();
        zip.start_file("assets/bank.sf2", opts).unwrap();
        zip.write_all(valid_sf2).unwrap();
        zip.start_file("assets/cabinet.wav", opts).unwrap();
        zip.write_all(b"NOT_A_VALID_WAV_IR").unwrap();
        zip.finish().unwrap();
    }

    let err = import_pack_bytes(&store, &cur.into_inner()).unwrap_err();
    assert!(!err.is_empty());
    assert!(
        store.catalog().unwrap().assets.is_empty(),
        "C2: failed pack import must leave ZERO orphan assets in index"
    );
    let sf2_dir = dir.path().join("tones").join("assets").join("sf2");
    let orphan_count = std::fs::read_dir(&sf2_dir).map(|rd| rd.count()).unwrap_or(0);
    assert_eq!(orphan_count, 0, "C2: failed pack import must leave ZERO orphan .sf2 files on disk");
}

#[test]
fn c3_legacy_migration_selects_real_sf2_bank_and_program() {
    let _lock = TONE_STORE_TEST_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let _guard = StoreRegistryGuard;

    let dir = tempfile::tempdir().unwrap();
    let legacy_dir = dir.path().join("soundfonts");
    std::fs::create_dir_all(&legacy_dir).unwrap();

    // Electric SF2 only has program 0 (NOT GM program 25 for steel!). Legacy `steel.tone` using it
    // must migrate to the real available preset `(0, 0)` instead of hardcoded `(0, 25)`.
    let electric_bytes = include_bytes!("../../../../../assets/SoundFonts/guitar_electric_clean.sf2");
    let mut legacy_payload = Vec::new();
    legacy_payload.extend_from_slice(b"XPSF2V1\nElectricInSteelSlot.sf2\0");
    legacy_payload.extend_from_slice(electric_bytes);
    std::fs::write(legacy_dir.join("steel.tone"), &legacy_payload).unwrap();

    let store = ToneStore::load(dir.path(), false);
    let migrated = store.get_preset("usr-legacy-steel").expect("legacy steel slot migrated");
    assert_eq!(migrated.source.kind, "external");
    assert_eq!(
        (migrated.source.bank, migrated.source.program),
        (0, 0),
        "C3: migration must resolve actual (bank, program) via select_preset instead of hardcoding 25"
    );
}

#[test]
fn tone_studio_leading_rest_loop_matches_normal_loudness_and_active_ab_branch() {
    let _lock = TONE_STORE_TEST_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let _guard = StoreRegistryGuard;
    use super::studio::{StartStudioLoopParams, StudioSessionKey, ToneStudioState};
    use crate::backing::BackingState;
    use stringnote_audio::{AbMode, AudioOutput};
    use stringnote_score::{
        TabArticulation, TabPlaybackLink, TabPlaybackNote, TabPlaybackStep, TabStrike, TabStrumKind,
    };

    let dir = tempfile::tempdir().unwrap();
    let store = ToneStore::load(dir.path(), false);
    let steel = store.get_preset("builtin:steel-warm-fingerstyle").unwrap();
    let mut boosted = steel.clone();
    boosted.dsp.eq.high_db = 6.0;
    boosted.dsp.eq.low_db = -5.0;

    let note_step = TabPlaybackStep {
        bar: 0,
        visit: 0,
        columns: (0.0, 1.0),
        quarter_beats: 2.0,
        notes: vec![TabPlaybackNote {
            string: 2,
            pitch: 60,
            link_to_next: TabPlaybackLink::None,
            pitch_effect: None,
            grace: None,
            articulation: TabArticulation::Normal,
            fret: Some(5),
        }],
        strum_interval_ms: 0,
        strum_kind: TabStrumKind::None,
        accent: false,
        palm_mute: false,
        let_ring: false,
        is_rest: false,
        strike: TabStrike::None,
        dead_strings: 0,
    };
    // 2.0s leading rest at 120 BPM (longer than the old 1.0s probe window that broke《后来》Solo!)
    let rest_step = TabPlaybackStep {
        bar: 0,
        visit: 0,
        columns: (0.0, 1.0),
        quarter_beats: 4.0,
        notes: vec![],
        strum_interval_ms: 0,
        strum_kind: TabStrumKind::None,
        accent: false,
        palm_mute: false,
        let_ring: false,
        is_rest: true,
        strike: TabStrike::None,
        dead_strings: 0,
    };

    let measure_note_rms = |steps: Vec<TabPlaybackStep>, skip_frames: usize, mode: AbMode| -> f32 {
        let (audio, outputs) = AudioOutput::in_memory();
        let backing = BackingState::with_in_memory_audio(audio);
        let studio = ToneStudioState::default();
        studio
            .start_loop(
                &backing,
                &store,
                StartStudioLoopParams {
                    steps,
                    bpm: 120.0,
                    baseline: steel.clone(),
                    draft: boosted.clone(),
                    ab_mode: mode,
                    session: Some(StudioSessionKey { client_id: "rest-qa".into(), seq: 1 }),
                },
            )
            .unwrap();
        let mut s = outputs.try_recv().unwrap();
        for _ in 0..(skip_frames * 2) {
            let _ = s.next();
        }
        let window = 24_000 * 2; // 0.5s stereo window right on the sounding note
        let samples: Vec<f32> = (0..window).map(|_| s.next().unwrap_or(0.0)).collect();
        studio.stop();
        let sq: f32 = samples.iter().map(|x| x * x).sum();
        (sq / samples.len() as f32).sqrt()
    };

    let rms_normal = measure_note_rms(vec![note_step.clone()], 0, AbMode::DraftB);
    let rms_leading_rest = measure_note_rms(vec![rest_step, note_step.clone()], 96_000, AbMode::DraftB);
    assert!(rms_normal > 0.05 && rms_leading_rest > 0.05, "both loops must be cleanly audible");
    let diff_db = (20.0 * (rms_leading_rest / rms_normal).log10()).abs();
    assert!(
        diff_db < 0.25,
        "Leading-rest loop must match normal loop loudness (diff={diff_db:.3} dB, normal={rms_normal:.5}, rest={rms_leading_rest:.5})"
    );

    // Also verify active-branch A/B/Dry processing stays audible on all three modes
    let rms_a = measure_note_rms(vec![note_step.clone()], 0, AbMode::BaselineA);
    let rms_dry = measure_note_rms(vec![note_step], 0, AbMode::DryBypass);
    assert!(rms_a > 0.05 && rms_dry > 0.05, "BaselineA ({rms_a}) and DryBypass ({rms_dry}) must remain calibrated");
}

#[test]
fn tone_studio_ab_switch_after_macro_drag_produces_clear_audible_difference() {
    let _lock = TONE_STORE_TEST_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let _guard = StoreRegistryGuard;
    use super::studio::{StartStudioLoopParams, StudioSessionKey, ToneStudioState, template_steps};
    use crate::backing::BackingState;
    use stringnote_audio::{AbMode, AudioOutput};

    let dir = tempfile::tempdir().unwrap();
    let store = ToneStore::load(dir.path(), false);
    let baseline = store.get_preset("builtin:steel-warm-fingerstyle").unwrap();
    let (steps, bpm) = template_steps("arpeggio");
    let key = StudioSessionKey { client_id: "ab-diag".into(), seq: 1 };

    let (audio, outputs) = AudioOutput::in_memory();
    let backing = BackingState::with_in_memory_audio(audio);
    let studio = ToneStudioState::default();
    let host_stopped = std::sync::Arc::new(Mutex::new(Vec::<Option<StudioSessionKey>>::new()));
    let host_stopped_cb = std::sync::Arc::clone(&host_stopped);
    studio
        .start_loop_with_host_notify(
            &backing,
            &store,
            StartStudioLoopParams {
                steps,
                bpm,
                baseline: baseline.clone(),
                draft: baseline.clone(),
                ab_mode: AbMode::DraftB,
                session: Some(key.clone()),
            },
            Some(std::sync::Arc::new(move |stopped| {
                host_stopped_cb.lock().unwrap().push(stopped);
            })),
        )
        .unwrap();
    let mut stream = outputs.try_recv().unwrap();

    // Exact JS macro updates: brightness=1.0, body=1.0, dynamics=1.0, space=0.88
    let mut draft = baseline.clone();
    draft.dsp.macro_knobs.brightness = 1.0;
    draft.dsp.eq.high_db = 7.5;
    draft.dsp.eq.presence_db = 5.5;
    draft.dsp.amp.tone = 0.96;
    studio.update_dsp_live(&store, draft.clone(), false, Some(1), Some(&key)).unwrap();

    draft.dsp.macro_knobs.body = 1.0;
    draft.dsp.eq.low_db = 6.5;
    draft.dsp.eq.hpf_hz = 48.0;
    draft.dsp.cabinet_ir.mix = 0.68;
    studio.update_dsp_live(&store, draft.clone(), false, Some(2), Some(&key)).unwrap();

    draft.dsp.macro_knobs.dynamics = 1.0;
    draft.performance.pick_intensity = 0.94;
    draft.dsp.compressor.amount = 0.68;
    studio.update_stage1_live(&store, draft.clone(), Some(3), Some(&key)).unwrap();

    draft.dsp.macro_knobs.space = 0.88;
    draft.dsp.reverb.mix = 0.65;
    draft.dsp.reverb.room_size = 0.80;
    draft.dsp.reverb.damping = 0.38;
    draft.dsp.stereo_width = 0.79;
    studio.update_dsp_live(&store, draft.clone(), false, Some(4), Some(&key)).unwrap();

    // Capture 1s of DraftB vs BaselineA vs DryBypass while active (`set_ab_mode` returns true)
    let mut capture = |mode: AbMode| -> Vec<f32> {
        assert!(studio.set_ab_mode(mode, Some(&key)).unwrap(), "active session must accept set_ab_mode");
        for _ in 0..4096 { let _ = stream.next(); }
        (0..48_000 * 2).map(|_| stream.next().unwrap_or(0.0)).collect()
    };
    let buf_b = capture(AbMode::DraftB);
    let buf_a = capture(AbMode::BaselineA);
    let buf_dry = capture(AbMode::DryBypass);

    let rms = |xs: &[f32]| (xs.iter().map(|x| x * x).sum::<f32>() / xs.len().max(1) as f32).sqrt();
    let stereo_side_ratio = |xs: &[f32]| {
        let mid: f32 = xs.as_chunks::<2>().0.iter().map(|p| ((p[0] + p[1]) * 0.5).powi(2)).sum();
        let side: f32 = xs.as_chunks::<2>().0.iter().map(|p| ((p[0] - p[1]) * 0.5).powi(2)).sum();
        (side / mid.max(1e-9)).sqrt()
    };
    assert!(rms(&buf_a) > 0.05 && rms(&buf_b) > 0.05 && rms(&buf_dry) > 0.04);
    assert!(
        (stereo_side_ratio(&buf_b) - stereo_side_ratio(&buf_a)).abs() > 0.15,
        "A vs B stereo/reverb difference must be clearly audible (A={}, B={})",
        stereo_side_ratio(&buf_a),
        stereo_side_ratio(&buf_b)
    );

    // Preempting via Backing MUST fire host_stopped callback with the exact key
    // AND subsequent set_ab_mode for that stale key MUST return false so UI can recover!
    backing.clear_for_library_restore(None).unwrap();
    assert_eq!(host_stopped.lock().unwrap().as_slice(), &[Some(key.clone())]);
    assert!(
        !studio.set_ab_mode(AbMode::BaselineA, Some(&key)).unwrap(),
        "preempted session must report false on set_ab_mode so frontend auto-recovers"
    );
}

#[test]
fn audit_validate_tone_key_is_metadata_only_and_falls_back_deleted_usr_presets() {
    let _lock = TONE_STORE_TEST_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let _guard = StoreRegistryGuard;

    let dir = tempfile::tempdir().unwrap();
    let store = ToneStore::load(dir.path(), false);
    let mut custom = store.get_preset("builtin:steel-warm-fingerstyle").unwrap();
    custom.id = "usr-fast-check".into();
    custom.builtin = false;
    let saved = store.save_preset(custom).unwrap();

    // Metadata-only validation must succeed without touching RAM SF2 cache
    assert_eq!(crate::backing::validate_tone_key(&saved.id).unwrap(), saved.id);
    assert_eq!(store.ram_cache_counts(), (0, 0, 0));

    // Deleted quick-slot preset falls back to its category; deleted generic usr-* falls back to steel
    assert_eq!(crate::backing::validate_tone_key("usr-slot-nylon").unwrap(), "nylon");
    assert_eq!(crate::backing::validate_tone_key("usr-deleted_123").unwrap(), "steel");

    // Malformed / non-ID tone keys must still be rejected
    assert!(crate::backing::validate_tone_key("banjo").is_err());
    assert!(crate::backing::validate_tone_key("usr-../evil").is_err());
    assert!(crate::backing::validate_tone_key("").is_err());
}

#[test]
fn audit_pack_hardening_undeclared_assets_windows_paths_and_readonly() {
    let _lock = TONE_STORE_TEST_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let _guard = StoreRegistryGuard;
    use std::io::{Cursor, Write};
    use zip::{CompressionMethod, ZipWriter, write::SimpleFileOptions};

    let dir = tempfile::tempdir().unwrap();
    let store = ToneStore::load(dir.path(), false);
    let base = store.get_preset("builtin:steel-warm-fingerstyle").unwrap();

    // 1. Archive with undeclared IR payload (`includesIr: false` but `assets/cabinet.wav` present) -> MUST reject
    let mut undeclared = Cursor::new(Vec::new());
    {
        let mut z = ZipWriter::new(&mut undeclared);
        let opts = SimpleFileOptions::default().compression_method(CompressionMethod::Stored);
        z.start_file("manifest.json", opts).unwrap();
        z.write_all(br#"{"schemaVersion":1,"minEngineVersion":"2.2.0","name":"T","author":"A","includesSf2":false,"includesIr":false,"includesNam":false}"#).unwrap();
        z.start_file("preset.json", opts).unwrap();
        z.write_all(&serde_json::to_vec(&base).unwrap()).unwrap();
        z.start_file("assets/cabinet.wav", opts).unwrap();
        z.write_all(b"RIFF\x00\x00\x00\x00WAVE").unwrap();
        z.finish().unwrap();
    }
    assert!(super::pack::import_pack_bytes(&store, &undeclared.into_inner()).is_err());

    // 2. Windows-style backslash entry (`assets\cabinet.wav`) with valid WAV IR -> accepted cleanly
    let mut wav = Vec::new();
    wav.extend_from_slice(b"RIFF");
    let data_bytes = 64u32 * 2;
    wav.extend_from_slice(&(36 + data_bytes).to_le_bytes());
    wav.extend_from_slice(b"WAVEfmt ");
    wav.extend_from_slice(&16u32.to_le_bytes());
    wav.extend_from_slice(&1u16.to_le_bytes());
    wav.extend_from_slice(&1u16.to_le_bytes());
    wav.extend_from_slice(&48_000u32.to_le_bytes());
    wav.extend_from_slice(&(48_000u32 * 2).to_le_bytes());
    wav.extend_from_slice(&2u16.to_le_bytes());
    wav.extend_from_slice(&16u16.to_le_bytes());
    wav.extend_from_slice(b"data");
    wav.extend_from_slice(&data_bytes.to_le_bytes());
    for i in 0..64i16 {
        let sample: i16 = if i == 0 { 12_000 } else { 0 };
        wav.extend_from_slice(&sample.to_le_bytes());
    }

    let mut win_zip = Cursor::new(Vec::new());
    {
        let mut z = ZipWriter::new(&mut win_zip);
        let opts = SimpleFileOptions::default().compression_method(CompressionMethod::Stored);
        z.start_file("manifest.json", opts).unwrap();
        z.write_all(br#"{"schemaVersion":1,"minEngineVersion":"2.2.0","name":"WinZip","author":"A","includesSf2":false,"includesIr":true,"includesNam":false,"irName":"cab.wav"}"#).unwrap();
        z.start_file("preset.json", opts).unwrap();
        z.write_all(&serde_json::to_vec(&base).unwrap()).unwrap();
        z.start_file("assets\\cabinet.wav", opts).unwrap();
        z.write_all(&wav).unwrap();
        z.finish().unwrap();
    }
    let win_bytes = win_zip.into_inner();
    let outcome = super::pack::import_pack_bytes(&store, &win_bytes).unwrap();
    assert!(outcome.preset.dsp.cabinet_ir.asset_id.as_deref().is_some_and(|id| id.starts_with("asset:ir:")));

    // 3. Missing external SF2 fallback clears stale `asset_sha256`
    let mut ext_recipe = base.clone();
    ext_recipe.source.kind = "external".into();
    ext_recipe.source.asset_id = "asset:sf2:missing1234567890".into();
    ext_recipe.source.asset_sha256 = Some("a".repeat(64));
    let recipe_outcome = super::pack::import_recipe_bytes(&store, &serde_json::to_vec(&ext_recipe).unwrap()).unwrap();
    assert_eq!(recipe_outcome.preset.source.kind, "builtin");
    assert_eq!(recipe_outcome.preset.source.asset_sha256, None);

    // 4. Read-only store rejects imports immediately
    let ro_store = ToneStore::load(dir.path(), true);
    assert!(super::pack::import_pack_bytes(&ro_store, &win_bytes).is_err());
    assert!(super::pack::import_recipe_bytes(&ro_store, &serde_json::to_vec(&base).unwrap()).is_err());
}

#[test]
fn audit_stopper_generation_and_cold_start_host_preemption() {
    use crate::backing::BackingState;
    use std::sync::atomic::{AtomicUsize, Ordering};
    use stringnote_audio::AudioOutput;

    let (audio, _outputs) = AudioOutput::in_memory();
    let backing = BackingState::with_in_memory_audio(audio);
    let hits = std::sync::Arc::new(AtomicUsize::new(0));

    // 1. Capture host_epoch, simulate competing host playback bumping epoch before cold-start registers
    let stale_epoch = backing.tone_studio_host_epoch();
    backing.clear_for_library_restore(None).unwrap();
    let hits_c = std::sync::Arc::clone(&hits);
    let (prepared, _) = backing
        .prepare_for_tone_studio(
            stale_epoch,
            1,
            std::sync::Arc::new(move || { hits_c.fetch_add(1, Ordering::SeqCst); }),
            || true,
        )
        .unwrap();
    assert!(!prepared, "Cold-start Tone Studio must abort when host_epoch advanced during off-lock render");

    // 2. Generation-tagged clear_tone_studio_stopper(Some(old_gen)) must NEVER clobber a newer stopper
    let fresh_epoch = backing.tone_studio_host_epoch();
    let hits_c2 = std::sync::Arc::clone(&hits);
    let (prepared2, _) = backing
        .prepare_for_tone_studio(
            fresh_epoch,
            5,
            std::sync::Arc::new(move || { hits_c2.fetch_add(1, Ordering::SeqCst); }),
            || true,
        )
        .unwrap();
    assert!(prepared2);
    backing.clear_tone_studio_stopper(Some(4));
    backing.clear_for_library_restore(None).unwrap();
    assert_eq!(hits.load(Ordering::SeqCst), 1, "Newer stopper gen=5 must remain installed after stale clear(4)");
}
