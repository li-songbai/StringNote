use super::guide_cache::GuideRequest;
use super::*;
use stringnote_score::{Score, decode_json};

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
            let started = start_backing_for_state(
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
        state.interrupt(true);
        assert!(state.tab_generation.check(tab).is_err());
        assert!(
            state.backing_generation.check(playing).is_ok(),
            "explicit background playback survives Home"
        );

        let reconfiguring = state.claim_backing("A", "widget", Some(playing)).unwrap();
        state.interrupt(false);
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
        assert_eq!(
            first_ptr, second_ptr,
            "subset A-B replay must reuse the cached guide buffer"
        );

        let _ = std::fs::remove_dir_all(&dir);
    }
}
