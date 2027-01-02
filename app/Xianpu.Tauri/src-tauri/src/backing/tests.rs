use super::{
    backing_track::{BackingRequest, start_backing_for_state},
    coordinator::Backing,
    guide_cache::{GuideRequest, SyncRequest},
    *,
};
use std::{
    path::PathBuf,
    sync::{
        Arc, Mutex,
        atomic::{AtomicU32, Ordering},
    },
};
use stringnote_audio::{AudioOutput, GuitarTone};
use stringnote_library::Library;
use stringnote_score::{BackingMetadata, Score, decode_json};

impl BackingState {
    pub(crate) fn with_in_memory_audio(audio: AudioOutput) -> Self {
        Self(
            Mutex::default(),
            audio,
            Mutex::default(),
            Arc::new(AtomicU32::new(0.8_f32.to_bits())),
        )
    }
}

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
            other: Default::default(),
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
            .replace(
                Some("song-a".into()),
                Some(path_a.clone()),
                Some(sample_meta("a.wav")),
            )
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
            .replace(
                Some("song-c".into()),
                Some(PathBuf::from("song-c.wav")),
                Some(sample_meta("c.wav")),
            )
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

        let midpoint = (LOOP_START + LOOP_END) / 2;
        let song_a = make_entry(
            &mut library,
            "松风晴日",
            make_pcm_wav(|frame| {
                if !(LOOP_START..LOOP_END).contains(&frame) {
                    24_000
                } else if frame < midpoint {
                    6_000
                } else {
                    -9_000
                }
            }),
        );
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
            let entry = library
                .lock()
                .unwrap()
                .load_for_playback(id)
                .expect("read song and backing");
            crate::activate(entry, &state).expect("activate song")
        };
        let start_song = |id: &str| {
            let imported = activate_song(id);
            let settings = imported.backing.expect("song has backing");
            let generation = state
                .0
                .lock()
                .unwrap()
                .claim_backing(id, "practice-view", None)
                .unwrap();
            let (started, _) = start_backing_for_state(
                &state,
                &library,
                BackingRequest {
                    generation,
                    speed: settings.speed_ratio.unwrap_or(1.0) as f32,
                    loop_range: settings.loop_a.zip(settings.loop_b),
                    volume: 1.0,
                    sync: None,
                    paused: false,
                    position: None,
                },
            )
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
            assert!(Arc::ptr_eq(
                guard.track.as_ref().expect("still have track A"),
                &decoded_a
            ));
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
            assert_eq!(
                rendered.len(),
                end,
                "playback stopped before requested sample"
            );
        };
        render_until(rate / 10);
        let initial = a_position();
        assert!(
            (0.275..0.325).contains(&initial),
            "expected A at 0.3 s, got {initial}"
        );

        let meta_b = library.lock().unwrap().score_meta(&song_b.id).expect("peek B");
        assert_eq!(meta_b.title, "海边灯塔");
        assert_eq!(
            a_position(),
            initial,
            "opening/cancelling B must not touch A's clock"
        );
        render_until(rate * 28 / 100);
        let after_peek = a_position();
        assert!(
            (0.455..0.505).contains(&after_peek),
            "A must continue playing, got {after_peek}"
        );

        let edited_b = library
            .lock()
            .unwrap()
            .edit(&meta_b.id, meta_b.revision, |score| {
                score.set_favorite(true);
                Ok(())
            })
            .expect("favorite B");
        assert!(
            library
                .lock()
                .unwrap()
                .score_meta(&song_b.id)
                .unwrap()
                .favorite
        );
        assert_eq!(a_position(), after_peek);
        render_until(rate * 55 / 100);
        let before_wrap = a_position();
        assert!(
            (0.725..0.775).contains(&before_wrap),
            "A must approach B=0.8, got {before_wrap}"
        );

        library
            .lock()
            .unwrap()
            .delete_score(&meta_b.id, edited_b.revision)
            .expect("delete B");
        assert!(
            !state
                .clear_if_score(&meta_b.id)
                .expect("do not clear A on B delete")
        );
        assert!(
            library.lock().unwrap().score_meta(&meta_b.id).is_err(),
            "B must be deleted"
        );
        assert_eq!(a_position(), before_wrap);
        render_until(loop_frames + rate / 20);
        let after_wrap = a_position();
        assert!(
            (0.225..0.275).contains(&after_wrap),
            "A must wrap from 0.8 to 0.2, got {after_wrap}"
        );
        render_until(loop_frames * 2);
        assert!(
            (0.18..0.19).contains(&rendered[0]),
            "start at A marker, not outside-loop marker: {}",
            rendered[0]
        );
        assert!(
            rendered[loop_frames - 1] < -0.27,
            "reach the last sample before B=0.8"
        );
        assert_eq!(
            rendered[loop_frames], rendered[0],
            "first sample after B repeats A"
        );
        assert_eq!(
            &rendered[..loop_frames],
            &rendered[loop_frames..],
            "A must play two identical full passes"
        );

        library
            .lock()
            .unwrap()
            .delete_score(&song_a.id, song_a.revision)
            .expect("delete A");
        assert!(state.clear_if_score(&song_a.id).expect("clear A"));
        {
            let guard = state.0.lock().unwrap();
            assert!(guard.score_id.is_none() && guard.backing_owner.is_none());
            assert!(guard.audio.is_none() && guard.track.is_none() && guard.playback.is_none());
            assert!(
                guard.backing_generation.check(generation_a).is_err(),
                "a stale A request cannot recover"
            );
        }
        assert!(
            samples.by_ref().take(rate / 10).count() < rate / 10,
            "deleted A must stop producing samples"
        );
        let generation_c = start_song(&song_c.id);
        assert_ne!(generation_a, generation_c);
        let mut samples = outputs.try_recv().expect("created C's sample stream");
        for _ in 0..rate / 20 {
            let sample = samples.next().expect("C produces new audio");
            assert!(
                (0.060..0.063).contains(&sample),
                "only C's samples may be played, got {sample}"
            );
        }
        eprintln!(
            "IN_MEMORY_LOOP_REGRESSION_PASS before_wrap={before_wrap:.3}s after_wrap={after_wrap:.3}s"
        );
    }

    #[test]
    fn activation_seq_blocks_out_of_order_opens_reopens_imports_and_stale_backing_refreshes() {
        let dir = IsolatedDir::new("activation-seq-regression");
        let mut library = Library::open(&dir.0).expect("open isolated library");
        let make_entry = |lib: &mut Library, title: &str, sample: i16| {
            let mut score = Score::new_lyric_score();
            score.title = title.into();
            lib.import(stringnote_score::PracticePack {
                score,
                audio: Some(make_pcm_wav(|_| sample)),
                backing: Some(sample_meta(&format!("{title}.wav"))),
            })
            .expect("import score")
        };

        let song_a = make_entry(&mut library, "曲目A", 6_000);
        let song_b = make_entry(&mut library, "曲目B", -12_000);
        let song_c = make_entry(&mut library, "曲目C", 3_000);
        let library = Mutex::new(library);

        let (audio, outputs) = AudioOutput::in_memory();
        let state = BackingState(
            Mutex::default(),
            audio,
            Mutex::default(),
            Arc::new(AtomicU32::new(0.75_f32.to_bits())),
        );

        // 1. Simulate slow open(A, seq=1) loaded from SQLite before open(B, seq=2) runs.
        let slow_entry_a = library
            .lock()
            .unwrap()
            .load_for_playback(&song_a.id)
            .expect("load A");
        let opened_b = crate::commands::library::open_score_with_seq(
            &library,
            &state,
            &song_b.id,
            Some(2),
        )
        .expect("open B with seq=2");
        assert!(opened_b.activated);
        let gen_b = state
            .0
            .lock()
            .unwrap()
            .claim_backing(&song_b.id, "practice-view", None)
            .expect("claim B");
        start_backing_for_state(
            &state,
            &library,
            BackingRequest {
                generation: gen_b,
                speed: 1.0,
                loop_range: Some((0.2, 0.8)),
                volume: 1.0,
                sync: None,
                paused: false,
                position: None,
            },
        )
        .expect("start B");
        let mut b_samples = outputs.try_recv().expect("B sample stream");
        assert!(b_samples.next().is_some());

        // Late arrival of slow A (seq=1) after SQLite read must NOT overwrite B or stop B's playback.
        let late_a = crate::commands::activate_with_seq(slow_entry_a, &state, Some(1))
            .expect("stale activate returns non-fatal result");
        assert!(!late_a.activated);
        // Fast-path stale open(A, seq=1) before SQLite read fails fast without touching BackingState.
        let fast_stale = crate::commands::library::open_score_with_seq(
            &library,
            &state,
            &song_a.id,
            Some(1),
        );
        assert!(fast_stale.is_err());
        {
            let snap = state.active_score_snapshot().unwrap();
            assert_eq!(snap.score_id.as_deref(), Some(song_b.id.as_str()));
            assert_eq!(snap.activation_seq, 2);
            let guard = state.0.lock().unwrap();
            guard.ensure_backing_owner(&song_b.id, "practice-view").unwrap();
            guard.backing_generation.check(gen_b).unwrap();
            assert!(guard.playback.as_ref().is_some_and(|p| !p.finished()));
        }

        // 2. A -> B -> A rapid reopen: open A with seq=3 supersedes B and gets a fresh generation,
        //    and another late seq=1/2 for A cannot reset seq=3's playback.
        let opened_a3 = crate::commands::library::open_score_with_seq(
            &library,
            &state,
            &song_a.id,
            Some(3),
        )
        .expect("reopen A with seq=3");
        assert!(opened_a3.activated);
        let gen_a3 = state
            .0
            .lock()
            .unwrap()
            .claim_backing(&song_a.id, "practice-view", None)
            .expect("claim A3");
        let stale_a_entry = library
            .lock()
            .unwrap()
            .load_for_playback(&song_a.id)
            .unwrap();
        let stale_a2 = crate::commands::activate_with_seq(stale_a_entry, &state, Some(2)).unwrap();
        assert!(!stale_a2.activated);
        assert!(state.0.lock().unwrap().backing_generation.check(gen_a3).is_ok());

        // 3. Stale import (seq=2 after seq=3) persists into SQLite but does NOT hijack active A.
        let mut incoming_score = Score::new_lyric_score();
        incoming_score.title = "外部导入".into();
        let imported = crate::store_import_with_seq(
            stringnote_score::PracticePack {
                score: incoming_score,
                audio: None,
                backing: None,
            },
            &library,
            &state,
            Some(2),
        )
        .expect("stale import still persists");
        assert!(!imported.activated);
        assert_eq!(
            library
                .lock()
                .unwrap()
                .score_meta(&imported.id)
                .unwrap()
                .title,
            "外部导入"
        );
        assert_eq!(
            state.active_score_snapshot().unwrap().score_id.as_deref(),
            Some(song_a.id.as_str())
        );
        assert!(state.0.lock().unwrap().backing_generation.check(gen_a3).is_ok());

        // 4. Stale backing refresh on non-active song B must NOT hijack active song A.
        let updated_b = library
            .lock()
            .unwrap()
            .detach_backing(&song_b.id, song_b.revision)
            .expect("detach B backing in SQLite");
        let refreshed_b = crate::commands::refresh_active(updated_b, &state).unwrap();
        assert!(!refreshed_b.activated);
        assert_eq!(
            state.active_score_snapshot().unwrap().score_id.as_deref(),
            Some(song_a.id.as_str())
        );

        // 5. Load-then-delete-then-activate race: cannot re-activate a song deleted after load.
        let loaded_c = library
            .lock()
            .unwrap()
            .load_for_playback(&song_c.id)
            .unwrap();
        library
            .lock()
            .unwrap()
            .delete_score(&song_c.id, song_c.revision)
            .unwrap();
        assert!(!state.clear_if_score(&song_c.id).unwrap());
        let zombie_c = crate::commands::activate_with_seq(loaded_c, &state, Some(4)).unwrap();
        assert!(!zombie_c.activated);
        assert_eq!(
            state.active_score_snapshot().unwrap().score_id.as_deref(),
            Some(song_a.id.as_str())
        );

        // 6. Library restore clears active score and advances barrier so pre-restore opens are rejected.
        state.clear_for_library_restore(Some(5)).unwrap();
        let snap_after_restore = state.active_score_snapshot().unwrap();
        assert_eq!(snap_after_restore.score_id, None);
        assert_eq!(snap_after_restore.activation_seq, 5);
        assert!(
            crate::commands::library::open_score_with_seq(&library, &state, &song_a.id, Some(4))
                .is_err()
        );
        // Post-restore open with seq=6 succeeds.
        let reopened_after_restore = crate::commands::library::open_score_with_seq(
            &library,
            &state,
            &song_a.id,
            Some(6),
        )
        .unwrap();
        assert!(reopened_after_restore.activated);
        assert_eq!(
            state.active_score_snapshot().unwrap().score_id.as_deref(),
            Some(song_a.id.as_str())
        );
    }

    #[test]
    fn backing_rebind_rejects_bad_audio_clears_cache_dedups_and_isolates_background_export() {
        let dir = IsolatedDir::new("p02-backing-export");
        let mut library = Library::open(&dir.0).expect("open isolated library");
        let make_score = |title: &str| {
            let mut score = Score::new_lyric_score();
            score.title = title.into();
            score
        };
        let wav_a = make_pcm_wav(|_| 6_000);
        let wav_b = make_pcm_wav(|_| -10_000);
        let song_a = library
            .import(stringnote_score::PracticePack {
                score: make_score("曲目A"),
                audio: Some(wav_a.clone()),
                backing: Some(sample_meta("a.wav")),
            })
            .expect("import A");
        let song_b = library
            .import(stringnote_score::PracticePack {
                score: make_score("曲目B"),
                audio: Some(wav_b.clone()),
                backing: Some(sample_meta("b.wav")),
            })
            .expect("import B");
        let library = Mutex::new(library);

        let (audio, _outputs) = AudioOutput::in_memory();
        let state = BackingState(
            Mutex::default(),
            audio,
            Mutex::default(),
            Arc::new(AtomicU32::new(0.75_f32.to_bits())),
        );

        // Activate A and start playback.
        let opened_a = crate::commands::library::open_score_with_seq(
            &library,
            &state,
            &song_a.id,
            Some(1),
        )
        .unwrap();
        assert!(opened_a.activated);
        let gen_a = state
            .0
            .lock()
            .unwrap()
            .claim_backing(&song_a.id, "practice-view", None)
            .unwrap();
        let assets_before = std::fs::read_dir(dir.0.join("assets")).unwrap().count();
        let old_guide_cache_ptr = Arc::as_ptr(&state.0.lock().unwrap().guide_cache);

        // 1. Bad audio (corrupt or unsupported channel count) must fail BEFORE touching DB, assets, or BackingState.
        assert!(crate::commands::validate_playable_backing(b"NOT_A_VALID_AUDIO").is_err());
        assert!(crate::commands::validate_playable_backing(&crate::test_pcm_wav(4)).is_err());
        assert_eq!(
            library.lock().unwrap().score_meta(&song_a.id).unwrap().revision,
            song_a.revision
        );
        assert_eq!(
            std::fs::read_dir(dir.0.join("assets")).unwrap().count(),
            assets_before
        );
        assert!(state.0.lock().unwrap().backing_generation.check(gen_a).is_ok());

        // 2. Stale revision on attach_backing fails without touching DB or BackingState.
        let stale_err = library
            .lock()
            .unwrap()
            .attach_backing(&song_a.id, song_a.revision + 99, "new.wav", wav_b.clone())
            .err()
            .unwrap();
        assert!(!stale_err.to_string().is_empty());
        assert!(state.0.lock().unwrap().backing_generation.check(gen_a).is_ok());

        // 3. Rebinding A with identical audio reuses content-addressed asset, increments revision,
        //    advances playback generation, and resets guide_cache so stale audio guides never persist.
        let rebound_a = library
            .lock()
            .unwrap()
            .attach_backing(&song_a.id, song_a.revision, "a-copy.wav", wav_a.clone())
            .expect("duplicate attach succeeds");
        assert_eq!(rebound_a.revision, song_a.revision + 1);
        assert_eq!(
            std::fs::read_dir(dir.0.join("assets")).unwrap().count(),
            assets_before,
            "duplicate audio must deduplicate on disk"
        );
        let refreshed_a = crate::commands::refresh_active(rebound_a, &state).unwrap();
        assert!(refreshed_a.activated);
        assert!(state.0.lock().unwrap().backing_generation.check(gen_a).is_err());
        let new_guide_cache_ptr = Arc::as_ptr(&state.0.lock().unwrap().guide_cache);
        assert_ne!(
            old_guide_cache_ptr, new_guide_cache_ptr,
            "rebinding active backing must invalidate old guide_cache"
        );

        // 4. Exporting B while A is active returns B's exact score & B's exact audio (never A's),
        //    and stale revision is rejected.
        let loaded_b = library.lock().unwrap().load(&song_b.id).unwrap();
        assert_eq!(loaded_b.revision, song_b.revision);
        let archive_b = loaded_b.pack.into_archive().unwrap();
        let unpacked_b = stringnote_score::PracticePack::read(std::io::Cursor::new(archive_b)).unwrap();
        assert_eq!(unpacked_b.score.title, "曲目B");
        assert_eq!(unpacked_b.audio.as_deref(), Some(wav_b.as_slice()));
        assert_eq!(
            unpacked_b.backing.as_ref().map(|m| m.original_file_name.as_str()),
            Some("b.wav")
        );
        assert!(
            library
                .lock()
                .unwrap()
                .export_score(&song_b.id, song_b.revision + 5)
                .is_err()
        );

        // 5. Reopening the library from disk preserves the rebound backing metadata & revision.
        drop(library);
        let reopened_lib = Library::open(&dir.0).expect("reopen isolated library");
        let persisted_a = reopened_lib.load_for_playback(&song_a.id).expect("load A after reopen");
        assert_eq!(persisted_a.revision, song_a.revision + 1);
        assert_eq!(
            persisted_a.pack.backing.as_ref().map(|m| m.original_file_name.as_str()),
            Some("a-copy.wav")
        );
        assert!(persisted_a.audio_path.as_ref().is_some_and(|p| p.is_file()));
    }

    #[test]
    fn full_backup_restore_verifies_songs_history_sha256_live_pcm_playback_and_missing_backing_error() {
        let src_dir = IsolatedDir::new("p03-src");
        let dst_dir = IsolatedDir::new("p03-dst");
        let ext_dir = IsolatedDir::new("p03-ext");

        let restored_wav = make_pcm_wav(|frame| {
            if frame < SAMPLE_RATE {
                13_500
            } else {
                -13_500
            }
        });
        let old_dst_wav = make_pcm_wav(|_| -20_000);

        // 1. Build isolated source library with 3 songs, multi-step edit history, and playable WAV.
        let (target_id, expected_sha256, backup_zip) = {
            let mut src = Library::open(&src_dir.0).expect("open source library");
            let mut s1 = Score::new_lyric_score();
            s1.title = "恢复验证首曲".into();
            s1.lines[0].edit_text("第一版歌词");
            let e1 = src
                .import(stringnote_score::PracticePack {
                    score: s1,
                    audio: Some(restored_wav.clone()),
                    backing: Some(sample_meta("restored.wav")),
                })
                .expect("import s1");
            let e1_id = e1.id.clone();
            let sha = e1
                .audio_path
                .as_ref()
                .and_then(|p| p.file_name())
                .and_then(|n| n.to_str())
                .expect("content-addressed sha256 filename")
                .to_string();
            assert_eq!(sha.len(), 64);
            src.edit(&e1_id, e1.revision, |s| {
                s.lines[0].edit_text("第二版歌词");
                Ok(())
            })
            .expect("edit s1");
            let mut s2 = Score::new_lyric_score();
            s2.title = "恢复验证二曲".into();
            src.import(stringnote_score::PracticePack {
                score: s2,
                audio: None,
                backing: None,
            })
            .expect("import s2");
            let mut s3 = Score::new_lyric_score();
            s3.title = "恢复验证三曲".into();
            src.import(stringnote_score::PracticePack {
                score: s3,
                audio: Some(restored_wav.clone()),
                backing: Some(sample_meta("restored-3.wav")),
            })
            .expect("import s3");
            let zip_path = ext_dir.0.join("full-backup.zip");
            src.export_backup_to_path(&zip_path)
                .expect("export full backup");
            (e1_id, sha, zip_path)
        };

        // 2. Destination library starts with a different active playing song; restore clears it.
        let (audio, outputs) = AudioOutput::in_memory();
        let state = BackingState(
            Mutex::default(),
            audio,
            Mutex::default(),
            Arc::new(AtomicU32::new(1.0_f32.to_bits())),
        );
        {
            let mut dst = Library::open(&dst_dir.0).expect("open destination library");
            let mut old = Score::new_lyric_score();
            old.title = "待替换旧曲".into();
            let old_entry = dst
                .import(stringnote_score::PracticePack {
                    score: old,
                    audio: Some(old_dst_wav),
                    backing: Some(sample_meta("old.wav")),
                })
                .expect("import old song");
            let dst_mutex = Mutex::new(dst);
            crate::commands::library::open_score_with_seq(
                &dst_mutex,
                &state,
                &old_entry.id,
                Some(1),
            )
            .expect("activate old song");
            assert_eq!(
                state.active_score_snapshot().unwrap().score_id.as_deref(),
                Some(old_entry.id.as_str())
            );

            let summary = dst_mutex
                .lock()
                .unwrap()
                .restore_backup_from_path(&backup_zip)
                .expect("restore backup into destination");
            assert_eq!(summary.songs, 3);
            assert_eq!(summary.assets, 1);
            state
                .clear_for_library_restore(Some(2))
                .expect("clear playback ownership on restore");
            assert_eq!(state.active_score_snapshot().unwrap().score_id, None);
        }

        // 3. Reopen restored library from disk and verify song count, content, history, SHA-256,
        //    and live decoded PCM playback!
        let restored_lib = Mutex::new(Library::open(&dst_dir.0).expect("reopen restored library"));
        {
            let mut lib = restored_lib.lock().unwrap();
            assert_eq!(lib.song_count().unwrap(), 3);
            let entry = lib.load(&target_id).expect("load restored song");
            assert_eq!(entry.pack.score.title, "恢复验证首曲");
            assert_eq!(entry.pack.score.lines[0].text, "第二版歌词");
            assert_eq!(entry.history.step, 1);
            assert!(entry.history.can_undo);
            let actual_sha = entry
                .audio_path
                .as_ref()
                .and_then(|p| p.file_name())
                .and_then(|n| n.to_str())
                .expect("restored sha256 filename");
            assert_eq!(actual_sha, expected_sha256);
            assert_eq!(entry.pack.audio.as_deref(), Some(restored_wav.as_slice()));

            // Undo & redo history survives restore cleanly.
            let undone = lib
                .move_history(
                    &target_id,
                    entry.revision,
                    stringnote_library::HistoryAction::Undo,
                )
                .expect("undo restored song");
            assert_eq!(undone.score.lines[0].text, "第一版歌词");
            let redone = lib
                .move_history(
                    &target_id,
                    undone.revision,
                    stringnote_library::HistoryAction::Redo,
                )
                .expect("redo restored song");
            assert_eq!(redone.score.lines[0].text, "第二版歌词");
        }

        let opened = crate::commands::library::open_score_with_seq(
            &restored_lib,
            &state,
            &target_id,
            Some(3),
        )
        .expect("open restored song");
        assert!(opened.activated);
        let generation = state
            .0
            .lock()
            .unwrap()
            .claim_backing(&target_id, "practice", None)
            .expect("claim restored backing");
        start_backing_for_state(
            &state,
            &restored_lib,
            BackingRequest {
                generation,
                speed: 1.0,
                loop_range: None,
                volume: 1.0,
                sync: None,
                paused: false,
                position: Some(0.05),
            },
        )
        .expect("start playback on restored backing");
        let mut samples = outputs.try_recv().expect("created restored playback stream");
        let rendered: Vec<f32> = samples.by_ref().take(512).collect();
        assert_eq!(rendered.len(), 512);
        assert!(
            rendered.iter().any(|&s| s > 0.25),
            "restored WAV playback should render expected positive PCM samples"
        );

        // 4. Simulate missing backing file on disk: score still opens cleanly, playback reports
        //    an explicit replaceable-audio error instead of panicking or hiding the score.
        let audio_file = dst_dir.0.join("assets").join(&expected_sha256);
        std::fs::remove_file(&audio_file).expect("remove isolated backing asset");
        let reopened = crate::commands::library::open_score_with_seq(
            &restored_lib,
            &state,
            &target_id,
            Some(4),
        )
        .expect("score with missing backing file must still open");
        assert_eq!(reopened.score.title, "恢复验证首曲");
        let play_err = state
            .validate_loop_end_for(&target_id, 0.5)
            .unwrap_err();
        assert!(
            play_err.contains("已保存的伴奏无法播放，可更换音频"),
            "unexpected missing-backing error: {play_err}"
        );
    }

    #[test]
    fn coexistence_matrix_enforces_mutual_exclusion_and_safe_mixing() {
        let dir = IsolatedDir::new("p11-coexistence");
        let mut lib = Library::open(&dir.0).expect("open isolated library");
        let raw_score = br#"{"Title":"Coexistence","Bpm":120,"TabSections":[{"Title":"Solo","ColumnsPerBar":4,"Bars":[{"Notes":[{"Column":0,"StringIndex":0,"Fret":"5"}],"ColumnMetas":[{"Column":0,"Duration":"Whole"}]}]}]}"#;
        let score: Score = decode_json(raw_score).expect("decode score");
        let entry = lib
            .import(stringnote_score::PracticePack {
                score,
                audio: Some(make_pcm_wav(|_| 7_000)),
                backing: Some(sample_meta("coexist.wav")),
            })
            .expect("import song");
        let song_id = entry.id.clone();
        let revision = entry.revision;
        let steps = entry.pack.score.tab_editor_preview(0, None).unwrap();
        let library = Mutex::new(lib);

        let (output, _rx) = AudioOutput::in_memory();
        let state = BackingState(
            Mutex::default(),
            output,
            Mutex::default(),
            Arc::new(AtomicU32::new(0.8_f32.to_bits())),
        );
        let opened = library.lock().unwrap().load_for_playback(&song_id).unwrap();
        crate::activate(opened, &state).expect("activate song");

        // 1. Standalone metronome + short guitar audition may coexist,
        //    and starting backing stops BOTH standalone metronome and audition!
        {
            let mut guard = state.0.lock().unwrap();
            guard
                .ensure_metronome_may_start("blocked")
                .expect("metronome allowed when idle");
            guard.metronome = Some(state.1.metronome(100, 4, 0.5).unwrap());
        }
        state
            .audition_chords(steps.clone(), 120, GuitarTone::Steel)
            .expect("audition allowed alongside metronome");
        assert!(state.resource_snapshot().has_metronome);
        assert!(state.resource_snapshot().has_audition);

        let gen1 = state
            .0
            .lock()
            .unwrap()
            .claim_backing(&song_id, "practice", None)
            .unwrap();
        let (_started, stopped_metro) = start_backing_for_state(
            &state,
            &library,
            BackingRequest {
                generation: gen1,
                speed: 1.0,
                loop_range: None,
                volume: 0.8,
                sync: None,
                paused: false,
                position: Some(0.0),
            },
        )
        .expect("start backing");
        assert!(
            stopped_metro.is_some_and(|s| !s.playing),
            "starting backing must stop standalone metronome and emit updated status"
        );
        let snap_after_backing = state.resource_snapshot();
        assert!(snap_after_backing.has_backing_playback);
        assert!(!snap_after_backing.has_metronome);
        assert!(!snap_after_backing.has_audition);

        // 2. While backing is active, standalone/tray metronome is rejected without disturbing backing;
        //    short chord audition is allowed to mix without stopping backing.
        assert!(
            state
                .0
                .lock()
                .unwrap()
                .ensure_metronome_may_start("伴奏播放中拒绝独立节拍器")
                .is_err()
        );
        assert!(state.resource_snapshot().has_backing_playback);
        state
            .audition_chords(steps.clone(), 120, GuitarTone::Steel)
            .expect("short chord audition may mix during backing");
        assert!(state.resource_snapshot().has_backing_playback);
        assert!(state.resource_snapshot().has_audition);

        // 3. Starting Tab Preview must stop active backing AND clear audition (no overlapping clocks).
        let tab_gen = state.0.lock().unwrap().tab_generation.advance();
        let tab_stopped_metro = state
            .start_tab_preview(
                TabPreviewRequest {
                    cache_key: Some(TabPreviewCacheKey::new(
                        song_id.clone(),
                        revision,
                        0,
                        None,
                        false,
                        120.0,
                        "steel",
                    )),
                    steps: steps.clone(),
                    bpm: 120.0,
                    tone: "steel".into(),
                    looping: false,
                    count_in: None,
                    follow_columns: false,
                    editor_session: None,
                    click: None,
                    start_bar: None,
                },
                tab_gen,
            )
            .expect("start tab preview");
        assert!(tab_stopped_metro.is_none());
        let snap_after_tab = state.resource_snapshot();
        assert!(snap_after_tab.has_tab_preview);
        assert!(!snap_after_tab.has_backing_playback);
        assert!(!snap_after_tab.has_audition);
        assert!(
            state
                .backing_position_for(Some(&song_id), Some(gen1))
                .is_err(),
            "old backing generation must be invalidated once tab preview takes over"
        );

        // 4. Starting standalone metronome stops active tab preview cleanly.
        {
            let mut guard = state.0.lock().unwrap();
            guard
                .ensure_metronome_may_start("blocked")
                .expect("metronome may stop tab preview");
            guard.metronome = Some(state.1.metronome(96, 4, 0.5).unwrap());
        }
        let snap_after_metro = state.resource_snapshot();
        assert!(snap_after_metro.has_metronome);
        assert!(!snap_after_metro.has_tab_preview);
    }

    #[test]
    fn stale_position_polls_paused_seek_stop_during_prepare_and_interrupt_recovery() {
        let dir = IsolatedDir::new("p11-races");
        let mut lib = Library::open(&dir.0).expect("open isolated library");
        let make_song = |lib: &mut Library, title: &str, marker: i16| {
            let mut s = Score::new_lyric_score();
            s.title = title.into();
            lib.import(stringnote_score::PracticePack {
                score: s,
                audio: Some(make_pcm_wav(move |_| marker)),
                backing: Some(sample_meta(&format!("{title}.wav"))),
            })
            .unwrap()
        };
        let song_a = make_song(&mut lib, "竞态曲A", 6_000);
        let song_b = make_song(&mut lib, "竞态曲B", -11_000);
        let library = Mutex::new(lib);

        let (output, rx) = AudioOutput::in_memory();
        let state = BackingState(
            Mutex::default(),
            output,
            Mutex::default(),
            Arc::new(AtomicU32::new(0.8_f32.to_bits())),
        );

        // 1. Start A, then switch rapidly to B -> stale A poll/duration MUST fail, never move B's cursor!
        crate::commands::library::open_score_with_seq(&library, &state, &song_a.id, Some(1))
            .unwrap();
        let gen_a = state
            .0
            .lock()
            .unwrap()
            .claim_backing(&song_a.id, "owner-a", None)
            .unwrap();
        start_backing_for_state(
            &state,
            &library,
            BackingRequest {
                generation: gen_a,
                speed: 1.0,
                loop_range: None,
                volume: 0.8,
                sync: None,
                paused: false,
                position: Some(0.25),
            },
        )
        .unwrap();
        let _stream_a = rx.recv().unwrap();
        let pos_a = state
            .backing_position_for(Some(&song_a.id), Some(gen_a))
            .unwrap();
        assert_eq!(pos_a.score_id.as_deref(), Some(song_a.id.as_str()));
        assert_eq!(pos_a.generation, gen_a);

        // Switch to B and start paused at 0.3s.
        crate::commands::library::open_score_with_seq(&library, &state, &song_b.id, Some(2))
            .unwrap();
        let gen_b = state
            .0
            .lock()
            .unwrap()
            .claim_backing(&song_b.id, "owner-b", None)
            .unwrap();
        start_backing_for_state(
            &state,
            &library,
            BackingRequest {
                generation: gen_b,
                speed: 0.75,
                loop_range: Some((0.2, 1.4)),
                volume: 0.8,
                sync: None,
                paused: true,
                position: Some(0.3),
            },
        )
        .unwrap();
        let mut stream_b = rx.recv().unwrap();

        assert!(
            state
                .backing_position_for(Some(&song_a.id), Some(gen_a))
                .is_err(),
            "stale song A poll must be rejected after switching to song B"
        );
        assert!(
            state.track_duration_for(Some(&song_a.id)).is_err(),
            "stale song A duration lookup must be rejected after switching to song B"
        );
        assert!(
            state
                .seek_backing_for(&song_b.id, "owner-b", Some(gen_a), 0.9)
                .is_err(),
            "stale generation seek must be rejected"
        );

        // 2. Seeking while paused moves position and stays paused.
        std::thread::scope(|scope| {
            let drainer = scope.spawn(|| {
                let _ = stream_b.by_ref().take(512).count();
            });
            state
                .seek_backing_for(&song_b.id, "owner-b", Some(gen_b), 0.95)
                .unwrap();
            drainer.join().unwrap();
        });
        let pos_b = state
            .backing_position_for(Some(&song_b.id), Some(gen_b))
            .unwrap();
        assert!(pos_b.paused, "seeking while paused must remain paused");
        assert!(
            (pos_b.position - 0.95).abs() < 0.05,
            "expected paused seek near 0.95s, got {}",
            pos_b.position
        );

        // 3. Interrupt (headphone unplug / Android focus loss) vs background keep:
        //    keep_backing=true retains active backing; keep_backing=false pauses & invalidates old generation.
        state
            .0
            .lock()
            .unwrap()
            .playback
            .as_ref()
            .unwrap()
            .set_paused(false);
        assert!(state
            .0
            .lock()
            .unwrap()
            .apply_interruption(super::super::coordinator::InterruptionKind::BackgroundKeep)
            .is_none());
        assert!(
            !state
                .0
                .lock()
                .unwrap()
                .playback
                .as_ref()
                .unwrap()
                .is_paused()
        );
        let paused_at = state
            .0
            .lock()
            .unwrap()
            .apply_interruption(super::super::coordinator::InterruptionKind::BackgroundStop)
            .expect("BackgroundStop must return paused position");
        assert!(
            (paused_at - 0.95).abs() < 0.08,
            "interrupt must preserve paused position, got {paused_at}"
        );
        assert!(
            state
                .0
                .lock()
                .unwrap()
                .playback
                .as_ref()
                .unwrap()
                .is_paused()
        );
        assert!(
            state
                .0
                .lock()
                .unwrap()
                .backing_generation
                .check(gen_b)
                .is_err(),
            "interrupt(false) must invalidate in-flight pre-interrupt generation"
        );

        // 4. Stop during prepare: stop_backing before start_backing commits cancels cleanly.
        let gen_cancel = state
            .0
            .lock()
            .unwrap()
            .claim_backing(&song_b.id, "owner-b", None)
            .unwrap();
        state
            .0
            .lock()
            .unwrap()
            .stop_backing_if_owner(&song_b.id, "owner-b");
        let cancelled = start_backing_for_state(
            &state,
            &library,
            BackingRequest {
                generation: gen_cancel,
                speed: 1.0,
                loop_range: None,
                volume: 0.8,
                sync: None,
                paused: false,
                position: None,
            },
        );
        assert!(cancelled.is_err(), "stop during prepare must cancel commit");
        assert!(!state.resource_snapshot().has_backing_playback);
    }

    #[test]
    fn repeated_multi_song_open_play_stop_close_keeps_threads_caches_and_device_bounded() {
        let dir = IsolatedDir::new("p11-resources");
        let mut lib = Library::open(&dir.0).expect("open isolated library");
        let mut songs = Vec::new();
        for idx in 0..8 {
            let json = format!(
                r#"{{"Title":"资源曲{idx}","Bpm":120,"TabSections":[{{"Title":"Intro","ColumnsPerBar":4,"Bars":[{{"Notes":[{{"Column":0,"StringIndex":0,"Fret":"{idx}"}}],"ColumnMetas":[{{"Column":0,"Duration":"Whole"}}]}}]}}]}}"#
            );
            let score: Score = decode_json(json.as_bytes()).unwrap();
            let entry = lib
                .import(stringnote_score::PracticePack {
                    score,
                    audio: Some(make_pcm_wav(move |_| 5_000 + (idx as i16) * 200)),
                    backing: Some(sample_meta(&format!("res-{idx}.wav"))),
                })
                .unwrap();
            let steps = entry.pack.score.tab_editor_preview(0, None).unwrap();
            songs.push((entry.id, entry.revision, steps));
        }
        let library = Mutex::new(lib);

        let (output, rx) = AudioOutput::in_memory();
        let state = BackingState(
            Mutex::default(),
            output,
            Mutex::default(),
            Arc::new(AtomicU32::new(0.8_f32.to_bits())),
        );

        for (seq, (song_id, revision, steps)) in songs.iter().enumerate() {
            crate::commands::library::open_score_with_seq(
                &library,
                &state,
                song_id,
                Some((seq + 1) as u64),
            )
            .unwrap();
            let generation = state
                .0
                .lock()
                .unwrap()
                .claim_backing(song_id, "cycle", None)
                .unwrap();
            start_backing_for_state(
                &state,
                &library,
                BackingRequest {
                    generation,
                    speed: 1.0,
                    loop_range: Some((0.2, 1.0)),
                    volume: 0.8,
                    sync: None,
                    paused: false,
                    position: None,
                },
            )
            .unwrap();
            let mut stream = rx.recv().unwrap();
            let _ = stream.by_ref().take(128).count();
            drop(stream);

            // Start a tab preview (stops backing and exercises bounded LRU preview cache).
            let tab_gen = state.0.lock().unwrap().tab_generation.advance();
            state
                .start_tab_preview(
                    TabPreviewRequest {
                        cache_key: Some(TabPreviewCacheKey::new(
                            song_id.clone(),
                            *revision,
                            0,
                            None,
                            false,
                            120.0,
                            "steel",
                        )),
                        steps: steps.clone(),
                        bpm: 120.0,
                        tone: "steel".into(),
                        looping: false,
                        count_in: None,
                        follow_columns: false,
                        editor_session: None,
                        click: None,
                        start_bar: None,
                    },
                    tab_gen,
                )
                .unwrap();
            let _tab_stream = rx.recv().unwrap();
            state.0.lock().unwrap().stop_tab_preview();

            let mid = state.resource_snapshot();
            assert!(
                mid.tab_preview_cache_entries <= 3,
                "tab preview cache must stay bounded at <= 3 entries, got {}",
                mid.tab_preview_cache_entries
            );
            assert!(
                mid.tab_preview_cache_bytes <= 96 * 1024 * 1024,
                "tab preview cache bytes exceeded cap"
            );
            assert!(mid.guide_cache_entries <= 2);
            assert!(!mid.has_backing_playback);
            assert!(!mid.has_tab_preview);
        }

        // Clearing/closing releases score, track, caches, idle device, and all decode threads.
        state
            .clear_for_library_restore(Some(99))
            .expect("clear on close/restore");
        assert!(state.release_idle_device().expect("release idle device"));
        let final_snap = state.resource_snapshot();
        assert!(!final_snap.has_score);
        assert!(!final_snap.has_track);
        assert!(!final_snap.has_backing_playback);
        assert!(!final_snap.has_tab_preview);
        assert!(!final_snap.has_metronome);
        assert!(!final_snap.has_audition);
        assert!(!final_snap.has_pending_guide);
        assert_eq!(final_snap.guide_cache_entries, 0);
        assert_eq!(final_snap.tab_preview_cache_entries, 0);
        assert_eq!(final_snap.tab_preview_cache_bytes, 0);
        assert!(!final_snap.has_open_device);

        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(3);
        while state.1.active_backing_streams() > 0 {
            assert!(
                std::time::Instant::now() < deadline,
                "leaked backing threads after closing all songs: {}",
                state.1.active_backing_streams()
            );
            std::thread::sleep(std::time::Duration::from_millis(10));
        }
    }

    #[test]
    fn r1_native_activation_seq_strictly_rejects_stale_and_exposes_floor_for_rebuilt_frontend() {
        let dir = IsolatedDir::new("r1-seq-floor");
        let mut library = Library::open(&dir.0).expect("open isolated library");
        let make_entry = |lib: &mut Library, title: &str, sample: i16| {
            let mut score = Score::new_lyric_score();
            score.title = title.into();
            lib.import(stringnote_score::PracticePack {
                score,
                audio: Some(make_pcm_wav(|_| sample)),
                backing: Some(sample_meta(&format!("{title}.wav"))),
            })
            .expect("import score")
        };

        let song_a = make_entry(&mut library, "常驻曲A", 4_000);
        let song_b = make_entry(&mut library, "目标曲B", -8_000);
        let library = Mutex::new(library);

        let (audio, outputs) = AudioOutput::in_memory();
        let state = BackingState(
            Mutex::default(),
            audio,
            Mutex::default(),
            Arc::new(AtomicU32::new(0.75_f32.to_bits())),
        );

        // 1. Native stays alive with active A at activation_seq = 40 and active playback.
        let opened_a = crate::commands::library::open_score_with_seq(
            &library,
            &state,
            &song_a.id,
            Some(40),
        )
        .expect("open A at seq 40");
        assert!(opened_a.activated);
        let gen_a = state
            .0
            .lock()
            .unwrap()
            .claim_backing(&song_a.id, "practice-view", None)
            .expect("claim A");
        start_backing_for_state(
            &state,
            &library,
            BackingRequest {
                generation: gen_a,
                speed: 1.0,
                loop_range: Some((0.2, 0.8)),
                volume: 1.0,
                sync: None,
                paused: false,
                position: None,
            },
        )
        .expect("start A");
        let mut a_samples = outputs.try_recv().expect("A sample stream");
        assert!(a_samples.next().is_some());

        // 2. Rebuilt frontend that lags behind (sending 1, 2, or 40) MUST be strictly rejected
        //    by Rust without disturbing A's ownership, playback, or monotonic activation_seq.
        for stale_seq in [1u64, 2, 40] {
            let err = crate::commands::library::open_score_with_seq(
                &library,
                &state,
                &song_b.id,
                Some(stale_seq),
            );
            assert!(
                err.is_err(),
                "stale seq {stale_seq} must be rejected when native activation_seq is 40"
            );
        }
        let snap = state.active_score_snapshot().expect("snapshot A");
        assert_eq!(snap.score_id.as_deref(), Some(song_a.id.as_str()));
        assert_eq!(snap.activation_seq, 40);
        {
            let guard = state.0.lock().unwrap();
            guard.ensure_backing_owner(&song_a.id, "practice-view").unwrap();
            guard.backing_generation.check(gen_a).unwrap();
            assert!(guard.playback.as_ref().is_some_and(|p| !p.finished()));
        }

        // 3. After syncing floor from active_score_snapshot(), seq = floor + 1 (41) succeeds on first try.
        let synced_next = snap.activation_seq + 1;
        let opened_b = crate::commands::library::open_score_with_seq(
            &library,
            &state,
            &song_b.id,
            Some(synced_next),
        )
        .expect("synced open B at seq 41");
        assert!(opened_b.activated);
        let snap_b = state.active_score_snapshot().expect("snapshot B");
        assert_eq!(snap_b.score_id.as_deref(), Some(song_b.id.as_str()));
        assert_eq!(snap_b.activation_seq, 41);

        // 4. Even after active score is cleared (score_id = None, activation_seq = 45),
        //    stale seq <= 45 is still strictly rejected and floor + 1 (46) succeeds cleanly.
        state
            .clear_for_library_restore(Some(45))
            .expect("clear for restore at seq 45");
        let snap_cleared = state.active_score_snapshot().expect("snapshot cleared");
        assert_eq!(snap_cleared.score_id, None);
        assert_eq!(snap_cleared.activation_seq, 45);
        for stale_seq in [1u64, 41, 45] {
            assert!(
                crate::commands::library::open_score_with_seq(
                    &library,
                    &state,
                    &song_a.id,
                    Some(stale_seq),
                )
                .is_err(),
                "stale seq {stale_seq} must remain rejected after clear_for_library_restore(45)"
            );
        }
        let reopened_a = crate::commands::library::open_score_with_seq(
            &library,
            &state,
            &song_a.id,
            Some(snap_cleared.activation_seq + 1),
        )
        .expect("reopen A at seq 46");
        assert!(reopened_a.activated);
        assert_eq!(
            state.active_score_snapshot().unwrap().activation_seq,
            46
        );

        // 5. Missing/deleted score returns structured SCORE_NOT_FOUND distinct from STALE_ACTIVATION.
        let missing_err = crate::commands::library::open_score_with_seq(
            &library,
            &state,
            "00000000000000000000000000000000",
            Some(47),
        )
        .err()
        .expect("opening nonexistent score must fail");
        assert_eq!(missing_err.code, crate::commands::IpcErrorCode::ScoreNotFound);
        assert!(
            missing_err.message.contains("曲谱不存在或已删除"),
            "missing score must return explicit missing message, got: {}",
            missing_err.message
        );
        let stale_err = crate::commands::library::open_score_with_seq(
            &library,
            &state,
            "00000000000000000000000000000000",
            Some(46),
        )
        .err()
        .expect("stale seq must fail before DB lookup");
        assert_eq!(stale_err.code, crate::commands::IpcErrorCode::StaleActivation);
        assert!(
            stale_err.message.contains(crate::commands::STALE_ACTIVATION_ERROR),
            "stale seq must return stale cancellation error rather than missing-score error, got: {}",
            stale_err.message
        );
    }
}

mod playback_generation_tests {
    use super::*;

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
        assert!(
            state.backing_generation.check(newer_backing).is_ok(),
            "cleanup of the old component must not stop the new player of the same song"
        );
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
        state.apply_interruption(super::super::coordinator::InterruptionKind::BackgroundKeep);
        assert!(state.tab_generation.check(tab).is_err());
        assert!(
            state.backing_generation.check(playing).is_ok(),
            "explicit background playback survives Home"
        );

        let reconfiguring = state.claim_backing("A", "widget", Some(playing)).unwrap();
        state.apply_interruption(super::super::coordinator::InterruptionKind::BackgroundStop);
        assert!(state.backing_generation.check(reconfiguring).is_err());
        assert!(state.backing_generation.check(playing).is_err());

        assert!(
            state
                .claim_backing("A", "widget", Some(reconfiguring))
                .is_err()
        );
        let explicit_resume = state.claim_backing("A", "widget", None).unwrap();
        assert!(state.backing_generation.check(explicit_resume).is_ok());
    }

    #[test]
    fn guide_cache_reuses_full_render_and_muted_start_defers_synthesis() {
        let dir =
            std::env::temp_dir().join(format!("stringnote-guide-cache-{}", std::process::id()));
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
            other: Default::default(),
        };
        let opened = library
            .import(stringnote_score::PracticePack {
                score,
                audio: Some(wav),
                backing: Some(meta),
            })
            .expect("import score with backing");
        let revision = opened.revision;
        let entry = library
            .load_for_playback(&opened.id)
            .expect("load for playback");
        let library = Mutex::new(library);
        let (output, _rx) = AudioOutput::in_memory();
        let state = BackingState(
            Mutex::default(),
            output,
            Mutex::default(),
            Arc::new(AtomicU32::new(0.0f32.to_bits())),
        );
        crate::activate(entry, &state).expect("activate song");

        let make_sync = || {
            Some(SyncRequest {
                bpm: 120,
                offset: 0.0,
                click: None,
                guide: Some(GuideRequest {
                    score_id: opened.id.clone(),
                    revision,
                    section: None,
                    tone: "steel".into(),
                }),
            })
        };

        // 1. Muted start skips synthesis and stores a pending lazy guide.
        let gen1 = state
            .0
            .lock()
            .unwrap()
            .claim_backing(&opened.id, "ui", None)
            .unwrap();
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
            assert!(
                guard.pending_guide.is_some(),
                "muted start should defer guide synthesis"
            );
            assert!(
                guard.guide_cache.lock().unwrap().is_empty(),
                "cache stays empty while muted"
            );
        }

        // 2. Unmuting triggers lazy synthesis and populates the cache.
        state.3.store(0.7f32.to_bits(), Ordering::Relaxed);
        state.trigger_pending_guide_if_needed();
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(5);
        while state.0.lock().unwrap().guide_cache.lock().unwrap().is_empty() {
            assert!(
                std::time::Instant::now() < deadline,
                "lazy guide synthesis timed out"
            );
            std::thread::sleep(std::time::Duration::from_millis(10));
        }

        // 3. Replaying an A-B subset reuses the exact cached Arc<PreparedTrack>.
        let first_ptr = {
            let guard = state.0.lock().unwrap();
            let cache = guard.guide_cache.lock().unwrap();
            Arc::as_ptr(cache[0].track.as_ref().unwrap())
        };
        let gen2 = state
            .0
            .lock()
            .unwrap()
            .claim_backing(&opened.id, "ui", Some(gen1))
            .unwrap();
        let (started, _) = start_backing_for_state(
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
        assert_eq!(
            first_ptr, second_ptr,
            "subset A-B replay must reuse the cached guide buffer"
        );

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn p16_interruption_and_resume_lifecycle_matrix() {
        use super::super::coordinator::InterruptionKind;

        let dir = std::env::temp_dir().join(format!(
            "stringnote-p16-interrupt-{}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&dir);
        let mut library = Library::open(&dir).expect("open library");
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
        let make_song = |lib: &mut Library, title: &str| {
            let score: Score = decode_json(
                format!(r#"{{"Title":"{title}","Bpm":120}}"#).as_bytes(),
            )
            .unwrap();
            let meta = BackingMetadata {
                schema_version: 1,
                title: title.into(),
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
                other: Default::default(),
            };
            let entry = lib
                .import(stringnote_score::PracticePack {
                    score,
                    audio: Some(wav.clone()),
                    backing: Some(meta),
                })
                .unwrap();
            let playback = lib.load_for_playback(&entry.id).unwrap();
            (entry, playback.audio_path)
        };
        let (song_a, audio_a) = make_song(&mut library, "SongA");
        let (song_b, audio_b) = make_song(&mut library, "SongB");
        let library = Mutex::new(library);
        let (output, rx) = AudioOutput::in_memory();
        let state = BackingState(
            Mutex::default(),
            output,
            Mutex::default(),
            Arc::new(AtomicU32::new(0.8_f32.to_bits())),
        );

        let start_song = |score_id: &str, audio: Option<std::path::PathBuf>, paused: bool| {
            state.replace(Some(score_id.into()), audio, None).unwrap();
            let generation = state
                .0
                .lock()
                .unwrap()
                .claim_backing(score_id, "ui", None)
                .unwrap();
            start_backing_for_state(
                &state,
                &library,
                BackingRequest {
                    generation,
                    speed: 1.0,
                    loop_range: None,
                    volume: 0.8,
                    sync: None,
                    paused,
                    position: Some(0.1),
                },
            )
            .unwrap();
            let _ = rx.recv().unwrap();
            generation
        };

        // 1. Active backing + TransientFocusLoss -> pauses and ONLY resumes same (score_id, generation).
        let gen1 = start_song(&song_a.id, audio_a.clone(), false);
        {
            let mut guard = state.0.lock().unwrap();
            assert!(guard.apply_interruption(InterruptionKind::TransientFocusLoss).is_some());
            assert!(guard.playback.as_ref().unwrap().is_paused());
            // Wrong score or wrong generation cannot resume.
            assert!(!guard.resume_after_interruption(&song_b.id, gen1));
            // Re-arm and verify exact match resumes.
            guard.playback.as_ref().unwrap().set_paused(false);
            guard.apply_interruption(InterruptionKind::TransientFocusLoss);
            assert!(guard.resume_after_interruption(&song_a.id, gen1));
            assert!(!guard.playback.as_ref().unwrap().is_paused());
            // Second duplicate resume call is a no-op.
            assert!(!guard.resume_after_interruption(&song_a.id, gen1));
        }

        // 2. Already user-paused backing + TransientFocusLoss -> MUST NOT auto-resume!
        let gen2 = start_song(&song_a.id, audio_a.clone(), true);
        {
            let mut guard = state.0.lock().unwrap();
            guard.apply_interruption(InterruptionKind::TransientFocusLoss);
            assert!(
                !guard.resume_after_interruption(&song_a.id, gen2),
                "user-paused playback must never auto-resume after transient interruption"
            );
            assert!(guard.playback.as_ref().unwrap().is_paused());
        }

        // 3. TransientFocusLoss followed by explicit user stop -> late focus gain MUST NOT auto-resume!
        let gen3 = start_song(&song_a.id, audio_a.clone(), false);
        {
            let mut guard = state.0.lock().unwrap();
            guard.apply_interruption(InterruptionKind::TransientFocusLoss);
            guard.stop_backing_if_owner(&song_a.id, "ui");
            assert!(!guard.resume_after_interruption(&song_a.id, gen3));
            assert!(guard.playback.is_none());
        }

        // 4. TransientFocusLoss followed by switching to Song B -> late resume MUST fail for both A and B!
        let gen4 = start_song(&song_a.id, audio_a.clone(), false);
        {
            let mut guard = state.0.lock().unwrap();
            guard.apply_interruption(InterruptionKind::TransientFocusLoss);
            guard.reset_for(Some(song_b.id.clone()), audio_b.clone());
            assert!(!guard.resume_after_interruption(&song_a.id, gen4));
            assert!(!guard.resume_after_interruption(&song_b.id, gen4));
        }

        // 5. DeviceDisconnected (headphone unplug), PermanentFocusLoss, BackgroundStop -> NEVER auto-resume!
        for kind in [
            InterruptionKind::DeviceDisconnected,
            InterruptionKind::PermanentFocusLoss,
            InterruptionKind::BackgroundStop,
        ] {
            let generation = start_song(&song_a.id, audio_a.clone(), false);
            let mut guard = state.0.lock().unwrap();
            guard.apply_interruption(kind);
            assert!(guard.playback.as_ref().unwrap().is_paused());
            assert!(
                !guard.resume_after_interruption(&song_a.id, generation),
                "{kind:?} must never auto-resume playback"
            );
        }

        // 6. BackgroundKeep keeps backing playing while stopping foreground-only tab preview.
        let _gen6 = start_song(&song_a.id, audio_a, false);
        {
            let mut guard = state.0.lock().unwrap();
            let tab_gen = guard.tab_generation.advance();
            assert!(guard.apply_interruption(InterruptionKind::BackgroundKeep).is_none());
            assert!(guard.tab_generation.check(tab_gen).is_err());
            assert!(!guard.playback.as_ref().unwrap().is_paused());
        }

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn p16_metronome_tray_and_source_stop_isolation() {
        let (output, _rx) = AudioOutput::in_memory();
        let state = BackingState(
            Mutex::default(),
            output,
            Mutex::default(),
            Arc::new(AtomicU32::new(0.8_f32.to_bits())),
        );
        state.replace(Some("song-1".into()), None, None).unwrap();

        // Start tray metronome + short audition simultaneously (coexistence allowed).
        {
            let mut guard = state.0.lock().unwrap();
            guard.ensure_metronome_may_start("blocked").unwrap();
            guard.metronome = Some(state.1.metronome(96, 4, 0.5).unwrap());
            guard.metro_from_tray = true;
            guard.metro_preset_by_tray = true;
        }
        let step = stringnote_score::chord_audition_step(
            [None, Some(3), Some(2), Some(0), Some(1), Some(0)],
            "",
        )
        .unwrap();
        state
            .audition_chords([step], 120, stringnote_audio::GuitarTone::Steel)
            .unwrap();
        assert!(state.resource_snapshot().has_metronome);
        assert!(state.resource_snapshot().has_audition);

        // Clearing audition MUST NOT stop tray metronome.
        state.clear_audition().unwrap();
        assert!(state.resource_snapshot().has_metronome);
        assert!(!state.resource_snapshot().has_audition);

        // Switching song preserves tray metronome (`metro_from_tray == true`).
        state.replace(Some("song-2".into()), None, None).unwrap();
        assert!(state.resource_snapshot().has_metronome);

        // Non-tray standalone metronome IS cleared on song switch.
        {
            let mut guard = state.0.lock().unwrap();
            guard.metro_from_tray = false;
        }
        state.replace(Some("song-3".into()), None, None).unwrap();
        assert!(!state.resource_snapshot().has_metronome);
    }

    #[test]
    fn p16_cache_invalidation_pre_offset_window_epoch_clear_and_nonblocking_lock() {
        use super::super::tab_preview::{TabPreviewCache, TabPreviewCacheKey};
        use stringnote_audio::GuitarTone;

        // A. Pre-offset window (req_end <= 0) must NOT poison guide_cache for later playable windows!
        let dir = std::env::temp_dir().join(format!(
            "stringnote-p16-cache-{}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&dir);
        let mut library = Library::open(&dir).expect("open library");
        let raw_score = br#"{"Title":"PreOffset","Bpm":120,"TabSections":[{"Title":"Solo","ColumnsPerBar":8,"Bars":[{"Notes":[{"Column":0,"StringIndex":0,"Fret":"5"}],"ColumnMetas":[{"Column":0,"Duration":"Whole"}]}]}]}"#;
        let score: Score = decode_json(raw_score).unwrap();
        let opened = library
            .import(stringnote_score::PracticePack {
                score,
                audio: None,
                backing: None,
            })
            .unwrap();
        let library = Mutex::new(library);
        let guide_cache = Mutex::new(Vec::new());
        let gain = Arc::new(AtomicU32::new(0.8_f32.to_bits()));

        // Request 1: loop [0.0, 1.0] BEFORE sync_offset = 5.0 => req_end = -4.0 <= 0.0
        let early = SyncRequest {
            bpm: 120,
            offset: 5.0,
            click: None,
            guide: Some(GuideRequest {
                score_id: opened.id.clone(),
                revision: opened.revision,
                section: Some(0),
                tone: "steel".into(),
            }),
        }
        .prepare(
            &library,
            Arc::clone(&gain),
            Some(super::super::guide_cache::GuideResolveContext {
                speed: 1.0,
                range: (0.0, 1.0),
                cache: &guide_cache,
            }),
        )
        .unwrap();
        assert!(early.sync.guide.is_none());
        assert!(
            guide_cache.lock().unwrap().is_empty(),
            "pre-offset empty window must not store a wildcard None into guide_cache"
        );

        // Request 2: playable window [5.0, 7.0] with identical key MUST synthesize & return audio!
        let playable = SyncRequest {
            bpm: 120,
            offset: 5.0,
            click: None,
            guide: Some(GuideRequest {
                score_id: opened.id.clone(),
                revision: opened.revision,
                section: Some(0),
                tone: "steel".into(),
            }),
        }
        .prepare(
            &library,
            Arc::clone(&gain),
            Some(super::super::guide_cache::GuideResolveContext {
                speed: 1.0,
                range: (5.0, 7.0),
                cache: &guide_cache,
            }),
        )
        .unwrap();
        assert!(
            playable.sync.guide.is_some(),
            "playable window after pre-offset window must not hit poisoned None cache entry"
        );
        assert_eq!(guide_cache.lock().unwrap().len(), 1);

        // B. TabPreviewCache::clear() epoch isolation + non-blocking BackingState lock discipline.
        let cache = Arc::new(TabPreviewCache::default());
        let steps = {
            let s: Score = decode_json(raw_score).unwrap();
            s.tab_editor_preview(0, None).unwrap()
        };
        let key = TabPreviewCacheKey::new(opened.id.clone(), 1, 0, None, false, 120.0, "steel");
        let (tx_started, rx_started) = std::sync::mpsc::channel();
        let (tx_release, rx_release) = std::sync::mpsc::channel();
        std::thread::scope(|scope| {
            let worker = scope.spawn({
                let cache = Arc::clone(&cache);
                let key = key.clone();
                let steps = steps.clone();
                move || {
                    cache
                        .get_or_render(key, || {
                            tx_started.send(()).unwrap();
                            rx_release.recv().unwrap();
                            stringnote_audio::Playback::prepare_tab(steps, 120.0, GuitarTone::Steel)
                        })
                        .unwrap()
                }
            });
            rx_started.recv().unwrap();
            // Clearing while render is in-flight advances epoch and must not block on render().
            cache.clear();
            tx_release.send(()).unwrap();
            let _rendered = worker.join().unwrap();
        });
        let (entries_after_clear, _) = cache.stats();
        assert_eq!(
            entries_after_clear, 0,
            "in-flight render started before clear() must not repopulate cleared TabPreviewCache"
        );

        // C. Verify slow prewarm synthesis never holds BackingState.0 mutex.
        let (output, _rx) = AudioOutput::in_memory();
        let state = Arc::new(BackingState(
            Mutex::default(),
            output,
            Mutex::default(),
            Arc::new(AtomicU32::new(0.8_f32.to_bits())),
        ));
        state.replace(Some(opened.id.clone()), None, None).unwrap();
        std::thread::scope(|scope| {
            let prewarm = scope.spawn({
                let state = Arc::clone(&state);
                let score_id = opened.id.clone();
                let key = key.clone();
                let steps = steps.clone();
                move || {
                    state
                        .prewarm_tab_preview(&score_id, key, steps, 120.0, "steel")
                        .unwrap();
                }
            });
            // Coordinator state lock must remain immediately responsive during synthesis.
            let snap = state.active_score_snapshot().unwrap();
            assert_eq!(snap.score_id.as_deref(), Some(opened.id.as_str()));
            prewarm.join().unwrap();
        });

        // D. Score switch & backing rebind (`refresh_if_score`) clear guide_cache so stale audio is never reused.
        let (refreshed_info, refreshed) = state.refresh_if_score(&opened.id, None, None).unwrap();
        assert!(refreshed && refreshed_info.is_none());
        assert_eq!(state.resource_snapshot().guide_cache_entries, 0);

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn r9_android_interruption_and_focus_gain_end_to_end_matrix() {
        use super::super::coordinator::InterruptionKind;

        // 1. Kotlin -> Rust event mapping covers every interruption category and rejects unknown kinds.
        assert_eq!(
            InterruptionKind::from_android_event("focus-transient"),
            Some(InterruptionKind::TransientFocusLoss)
        );
        assert_eq!(
            InterruptionKind::from_android_event("focus-permanent"),
            Some(InterruptionKind::PermanentFocusLoss)
        );
        assert_eq!(
            InterruptionKind::from_android_event("interrupted"),
            Some(InterruptionKind::PermanentFocusLoss)
        );
        assert_eq!(
            InterruptionKind::from_android_event("device-disconnected"),
            Some(InterruptionKind::DeviceDisconnected)
        );
        assert_eq!(
            InterruptionKind::from_android_event("background"),
            Some(InterruptionKind::BackgroundStop)
        );
        assert_eq!(
            InterruptionKind::from_android_event("background-keep"),
            Some(InterruptionKind::BackgroundKeep)
        );
        assert_eq!(InterruptionKind::from_android_event("unknown-kind"), None);

        let dir = std::env::temp_dir().join(format!(
            "stringnote-r9-android-interrupt-{}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&dir);
        let mut library = Library::open(&dir).expect("open library");
        let rate = 16_000u32;
        let pcm: Vec<u8> = (0..rate * 3).flat_map(|_| 0i16.to_le_bytes()).collect();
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

        let make_song = |lib: &mut Library, title: &str| {
            let score: Score = decode_json(
                format!(r#"{{"Title":"{title}","Bpm":120}}"#).as_bytes(),
            )
            .unwrap();
            let meta = BackingMetadata {
                schema_version: 1,
                title: title.into(),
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
                other: Default::default(),
            };
            let entry = lib
                .import(stringnote_score::PracticePack {
                    score,
                    audio: Some(wav.clone()),
                    backing: Some(meta),
                })
                .unwrap();
            let playback = lib.load_for_playback(&entry.id).unwrap();
            (entry, playback.audio_path)
        };
        let (song_a, audio_a) = make_song(&mut library, "R9SongA");
        let (song_b, audio_b) = make_song(&mut library, "R9SongB");
        let library = Mutex::new(library);
        let (output, rx) = AudioOutput::in_memory();
        let state = BackingState(
            Mutex::default(),
            output,
            Mutex::default(),
            Arc::new(AtomicU32::new(0.8_f32.to_bits())),
        );

        let start_song = |score_id: &str, audio: Option<std::path::PathBuf>, paused: bool, pos: f64| {
            state.replace(Some(score_id.into()), audio, None).unwrap();
            let generation = state
                .0
                .lock()
                .unwrap()
                .claim_backing(score_id, "ui", None)
                .unwrap();
            start_backing_for_state(
                &state,
                &library,
                BackingRequest {
                    generation,
                    speed: 1.0,
                    loop_range: None,
                    volume: 0.8,
                    sync: None,
                    paused,
                    position: Some(pos),
                },
            )
            .unwrap();
            let _ = rx.recv().unwrap();
            generation
        };

        // 2. Duplicate TransientFocusLoss (e.g. duck then call) + simultaneous audition:
        //    clears audition, pauses backing ONCE with preserved position, keeps resumable=true
        //    across duplicate transient events, resumes cleanly on first focus-gain, and ignores
        //    duplicate focus-gain.
        let gen1 = start_song(&song_a.id, audio_a.clone(), false, 0.4);
        let chord_step = stringnote_score::chord_audition_step(
            [None, Some(3), Some(2), Some(0), Some(1), Some(0)],
            "",
        )
        .unwrap();
        state
            .audition_chords([chord_step.clone()], 120, stringnote_audio::GuitarTone::Steel)
            .unwrap();
        assert!(state.resource_snapshot().has_audition);

        let t1 = state
            .handle_android_interruption(InterruptionKind::TransientFocusLoss)
            .unwrap();
        assert_eq!(t1.reason, "focus-transient");
        assert!(!t1.keep_backing);
        assert!(t1.resumable);
        let paused_pos = t1.position.expect("backing position reported");
        assert!(paused_pos >= 0.4 - 1e-6);
        assert!(!state.resource_snapshot().has_audition, "audition stops on transient loss");

        // Second consecutive TransientFocusLoss MUST preserve the armed resume candidate!
        let t2 = state
            .handle_android_interruption(InterruptionKind::TransientFocusLoss)
            .unwrap();
        assert!(t2.resumable, "duplicate transient loss must keep resume candidate armed");
        assert!((t2.position.unwrap() - paused_pos).abs() < 1e-6);

        let resumed = state
            .handle_android_focus_gain()
            .unwrap()
            .expect("focus-gain must resume exact backing session");
        assert_eq!(resumed.score_id, song_a.id);
        assert_eq!(resumed.generation, gen1);
        assert!((resumed.position - paused_pos).abs() < 1e-6);
        let pos_after = state.backing_position_for(Some(&song_a.id), Some(gen1)).unwrap();
        assert!(!pos_after.paused);

        // Duplicate focus-gain must be a strict no-op.
        assert_eq!(state.handle_android_focus_gain().unwrap(), None);

        // 3. BackgroundKeep preserves active backing & shared output clock while stopping audition/tab preview.
        state
            .audition_chords([chord_step.clone()], 120, stringnote_audio::GuitarTone::Steel)
            .unwrap();
        let bg_keep = state
            .handle_android_interruption(InterruptionKind::BackgroundKeep)
            .unwrap();
        assert_eq!(bg_keep.reason, "background-keep");
        assert!(bg_keep.keep_backing);
        assert!(!bg_keep.resumable);
        assert_eq!(bg_keep.position, None);
        assert!(!state.resource_snapshot().has_audition);
        assert!(!state.backing_position_for(Some(&song_a.id), Some(gen1)).unwrap().paused);

        // 4. User manual pause during transient pause cancels auto-resume; late focus-gain stays paused.
        let t3 = state
            .handle_android_interruption(InterruptionKind::TransientFocusLoss)
            .unwrap();
        assert!(t3.resumable);
        {
            let mut guard = state.0.lock().unwrap();
            guard.backing_generation.check(gen1).unwrap();
            guard.clear_interruption_resume();
            guard.playback.as_ref().unwrap().set_paused(true);
        }
        assert_eq!(
            state.handle_android_focus_gain().unwrap(),
            None,
            "user pause during transient loss must prevent auto-resume"
        );
        assert!(state.backing_position_for(Some(&song_a.id), Some(gen1)).unwrap().paused);

        // 5. Manual resume after claim_backing syncs backing_playback_generation so position polls
        //    and subsequent transient focus-loss/gain use the new generation cleanly.
        let gen2 = state
            .0
            .lock()
            .unwrap()
            .claim_backing(&song_a.id, "ui", None)
            .unwrap();
        {
            let mut guard = state.0.lock().unwrap();
            guard.backing_generation.check(gen2).unwrap();
            guard.clear_interruption_resume();
            guard.playback.as_ref().unwrap().set_paused(false);
            guard.backing_playback_generation = gen2;
        }
        assert!(!state.backing_position_for(Some(&song_a.id), Some(gen2)).unwrap().paused);
        let t4 = state
            .handle_android_interruption(InterruptionKind::TransientFocusLoss)
            .unwrap();
        assert!(t4.resumable);
        let resumed2 = state.handle_android_focus_gain().unwrap().unwrap();
        assert_eq!(resumed2.generation, gen2);

        // 6. TransientFocusLoss followed by DeviceDisconnected / PermanentFocusLoss / BackgroundStop
        //    MUST clear resume candidate and reject late focus-gain!
        for escalation in [
            InterruptionKind::DeviceDisconnected,
            InterruptionKind::PermanentFocusLoss,
            InterruptionKind::BackgroundStop,
        ] {
            let _g = start_song(&song_a.id, audio_a.clone(), false, 0.25);
            assert!(state
                .handle_android_interruption(InterruptionKind::TransientFocusLoss)
                .unwrap()
                .resumable);
            let escalated = state.handle_android_interruption(escalation).unwrap();
            assert!(!escalated.resumable, "{escalation:?} must clear resumable");
            assert_eq!(
                state.handle_android_focus_gain().unwrap(),
                None,
                "{escalation:?} must forbid auto-resume on subsequent focus-gain"
            );
        }

        // 7. Song switch after TransientFocusLoss invalidates stale focus-gain.
        let _gen_a = start_song(&song_a.id, audio_a.clone(), false, 0.2);
        assert!(state
            .handle_android_interruption(InterruptionKind::TransientFocusLoss)
            .unwrap()
            .resumable);
        state.replace(Some(song_b.id.clone()), audio_b, None).unwrap();
        assert_eq!(
            state.handle_android_focus_gain().unwrap(),
            None,
            "song switch must invalidate previous song's transient resume candidate"
        );

        // 8. Interrupting foreground-only sources (metronome + audition, no backing) releases idle device.
        state.replace(Some(song_a.id.clone()), None, None).unwrap();
        {
            let mut guard = state.0.lock().unwrap();
            guard.metronome = Some(state.1.metronome(100, 4, 0.6).unwrap());
        }
        state
            .audition_chords([chord_step], 120, stringnote_audio::GuitarTone::Steel)
            .unwrap();
        assert!(state.resource_snapshot().has_metronome);
        assert!(state.resource_snapshot().has_audition);
        assert!(
            !state.release_idle_device().unwrap(),
            "device must stay busy while metronome/audition are active"
        );
        let stopped_fg = state
            .handle_android_interruption(InterruptionKind::DeviceDisconnected)
            .unwrap();
        assert!(!stopped_fg.resumable);
        assert_eq!(stopped_fg.position, None);
        let snap = state.resource_snapshot();
        assert!(!snap.has_metronome);
        assert!(!snap.has_audition);
        assert!(!snap.has_open_device);
        assert!(
            state.release_idle_device().unwrap(),
            "idle OS audio device must be releasable after foreground-only sources stop"
        );

        let _ = std::fs::remove_dir_all(&dir);
    }
}
