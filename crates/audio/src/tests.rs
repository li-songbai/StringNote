use super::*;

#[test]
fn mute_gate_changes_active_audio_without_changing_its_length() {
    let output = AudioOutput::default();
    let source = SamplesBuffer::new(NonZeroU16::new(1).unwrap(), NonZeroU32::new(1000).unwrap(), vec![0.5; 20]);
    let mut active = output.mute_gate(source);
    assert_eq!(active.next(), Some(0.5));
    assert!(output.toggle_mute());
    assert_eq!(active.by_ref().nth(4), Some(0.0));
    assert!(!output.toggle_mute());
    assert_eq!(active.by_ref().nth(4), Some(0.5));
    assert_eq!(active.count(), 9);
}

#[test]
fn tab_loop_clock_excludes_the_one_time_count_in() {
    assert_tab_loop_clock(false);
    assert_tab_loop_clock(true);
}

fn assert_tab_loop_clock(switchable: bool) {
    let (player, mut output) = Player::new();
    let prepared = PreparedTrack {
        tab_mix: None,
        channels: NonZeroU16::new(2).unwrap(),
        sample_rate: NonZeroU32::new(48_000).unwrap(),
        samples: Arc::from(vec![-0.5; 4_800]),
        start_seconds: 0.0,
        end_seconds: 0.05,
        clipped_end: false,
    };
    let playback = Playback::start(
        &AudioOutput::default(),
        player,
        prepared,
        true,
        Some(vec![0.5; 4_800]),
        None,
        None,
        switchable,
        None,
    );
    assert!(output.by_ref().take(4_800).all(|sample| sample > 0.0));
    assert_eq!(playback.tab_preview_position(), None);
    assert!(output.by_ref().take(4_800).all(|sample| sample > 0.0));
    assert!(output.by_ref().take(2_400).all(|sample| sample < 0.0));
    let first = playback.tab_preview_position().unwrap();
    assert!(output.by_ref().take(4_800).all(|sample| sample < 0.0));
    let second = playback.tab_preview_position().unwrap();
    assert!((0.015..0.03).contains(&first));
    assert!((first - second).abs() < 0.006);
}

fn tone() -> Track {
    let rate = 16_000u32;
    let pcm: Vec<_> = (0..rate * 2)
        .flat_map(|frame| {
            let phase = std::f64::consts::TAU * 440.0 * f64::from(frame) / f64::from(rate);
            ((phase.sin() * 12_000.0) as i16).to_le_bytes()
        })
        .collect();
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
    Track::decode(wav.into()).unwrap()
}

fn guide_slot(track: PreparedTrack) -> SharedGuideSlot {
    let slot = Arc::new(OnceLock::new());
    let _ = slot.set(Arc::new(track));
    slot
}

#[test]
fn backing_guide_produces_guitar_after_score_rest_and_alignment_offset() {
    let score: stringnote_score::Score = stringnote_score::decode_json(br#"{"TabSections":[{"ColumnsPerBar":8,"Bars":[{"Notes":[{"Column":1,"StringIndex":1,"Fret":"8"}],"ColumnMetas":[{"Column":0,"Duration":"Eighth","IsRest":true}]}]}]}"#).unwrap();
    let steps = score.tab_editor_preview(0, None).unwrap();
    let mut source = tone().prepare(1.0, None).unwrap();
    let level = Arc::new(AtomicU32::new(0.7f32.to_bits()));
    let guide = soundfont::render_tab_preview(steps, 120.0, GuitarTone::Electric).unwrap();
    let rate = source.sample_rate().get() as usize;
    source.set_mix(practice_mix::BackingMix {
        backing_gain: Arc::new(AtomicU32::new(0.0f32.to_bits())),
        sync_offset: 0.3,
        bpm: 120,
        click: None,
        guide: Some((guide_slot(guide), Arc::clone(&level))),
    });
    let mix = source.by_ref();
    let actual: Vec<f32> = mix.by_ref().take(rate * 7 / 10).collect();
    level.store(0.0f32.to_bits(), Ordering::Relaxed);
    assert!(mix.by_ref().take(rate / 20).all(|s| s.abs() < 0.0001));
    level.store(0.7f32.to_bits(), Ordering::Relaxed);
    assert!(mix.take(rate / 10).any(|s| s.abs() > 0.002));
    assert!(actual[..rate / 2].iter().all(|sample| sample.abs() < 0.0001));
    assert!(actual[rate * 6 / 10..].iter().any(|sample| sample.abs() > 0.002),
        "the linked synth should be present even when the backing file is muted");
}

#[test]
fn backing_guide_and_click_repeat_and_seek_at_the_same_phase() {
    let score: stringnote_score::Score = stringnote_score::decode_json(br#"{"TabSections":[{"ColumnsPerBar":8,"Bars":[{"Notes":[{"Column":0,"StringIndex":1,"Fret":"8"}]}]}]}"#).unwrap();
    let steps = score.tab_editor_preview(0, None).unwrap();
    let track = tone();
    for speed in [1.0, 0.5, 0.75, 1.25] {
        let gain = Arc::new(AtomicU32::new(0.7f32.to_bits()));
        let make = |backing_gain: f32, click: bool, guitar: bool| {
            let mut stream = track.prepare(speed, Some((0.25, 1.25))).unwrap();
            let rate = stream.sample_rate().get();
            stream.set_mix(practice_mix::BackingMix {
                backing_gain: Arc::new(AtomicU32::new(backing_gain.to_bits())),
                sync_offset: 0.5,
                bpm: 120,
                click: click.then(|| (practice_mix::ClickTrack::new(rate, 4, 1.0), Arc::clone(&gain))),
                guide: guitar.then(|| (
                    guide_slot(render_backing_guide(steps.clone(), 120, 0.5, speed, stream.clock(), GuitarTone::Electric).unwrap().unwrap()),
                    Arc::new(AtomicU32::new(0.7f32.to_bits())),
                )),
            });
            stream
        };
        let stream = make(0.2, true, true);
        let frames = (stream.clock().output_duration * f64::from(stream.sample_rate().get())).round() as usize;
        let mixed: Vec<_> = stream.take(2 * frames).collect();
        assert_eq!(mixed.len(), 2 * frames);
        assert_eq!(&mixed[..frames], &mixed[frames..], "all lanes reset together at {speed}×");
        let only_guitar = make(0.0, false, true).take(frames).collect::<Vec<_>>();
        let only_click = make(0.0, true, false).take(frames).collect::<Vec<_>>();
        let only_backing = make(0.2, false, false).take(frames).collect::<Vec<_>>();
        let lead = frames / 4;
        assert!(only_guitar[..lead.saturating_sub(2)].iter().all(|sample| sample.abs() < 0.0001));
        assert!(only_click[..lead.saturating_sub(2)].iter().all(|sample| sample.abs() < 0.0001));
        assert!(only_guitar[lead..lead + 500].iter().any(|sample| sample.abs() > 0.002));
        assert!(only_click[lead..lead + 500].iter().any(|sample| sample.abs() > 0.002));
        for at in 0..frames {
            let sum = soundfont::soft_limit(only_backing[at] + only_click[at] + only_guitar[at]);
            assert!((mixed[at] - sum).abs() < 0.0001);
        }
        // C4-2: Full-scale backing + click + guitar layered mix stays soft-limited (no hard flat-top clipping!).
        let hot = make(1.0, true, true).take(frames).collect::<Vec<_>>();
        assert!(hot.iter().all(|s| s.is_finite() && s.abs() <= 1.0));
        let hard_clips = hot.windows(4).filter(|w| w.iter().all(|s| s.abs() >= 0.9999)).count();
        assert_eq!(hard_clips, 0, "hot backing+click+guitar mix must soft-limit rather than hard-clip");
        // Muting the metronome changes only its contribution, without seeking
        // or restarting the clock used by guitar and backing.
        let mut muted = make(0.0, true, true);
        muted.try_seek(Duration::from_secs_f64(muted.clock().output_duration * 0.25)).unwrap();
        gain.store(0.0f32.to_bits(), Ordering::Relaxed);
        let after_seek: Vec<_> = muted.take(450).collect();
        assert_eq!(after_seek, only_guitar[lead..lead + 450]);
    }
}

#[test]
fn backing_window_matches_full_guide_with_signed_offsets_and_two_wraps() {
    let score: stringnote_score::Score = stringnote_score::decode_json(br#"{"TabSections":[{"ColumnsPerBar":8,"Bars":[{"Notes":[{"Column":0,"StringIndex":1,"Fret":"8"}],"ColumnMetas":[{"Column":0,"Duration":"Half","LetRing":true}]}]}]}"#).unwrap();
    let steps = score.tab_editor_preview(0, None).unwrap();
    for speed in [0.5, 0.75] {
        for offset in [-0.37, 0.15] {
            let make = |window: bool| {
                let mut stream = tone().prepare(speed, Some((0.42, 0.77))).unwrap();
                let guide = if window {
                    render_backing_guide(steps.clone(), 120, offset, speed, stream.clock(), GuitarTone::Electric).unwrap().unwrap()
                } else {
                    soundfont::render_tab_preview(steps.clone(), 120.0 * f64::from(speed), GuitarTone::Electric).unwrap()
                };
                stream.set_mix(practice_mix::BackingMix {
                    backing_gain: Arc::new(AtomicU32::new(0.0f32.to_bits())),
                    sync_offset: offset,
                    bpm: 120,
                    click: None,
                    guide: Some((guide_slot(guide), Arc::new(AtomicU32::new(0.7f32.to_bits())))),
                });
                stream
            };
            let stream = make(true);
            let frames = (stream.clock().output_duration * f64::from(stream.sample_rate().get())).round() as usize;
            let actual: Vec<_> = stream.take(frames * 3).collect();
            let expected: Vec<_> = make(false).take(frames).collect();
            assert!(expected[..200].iter().any(|sample| sample.abs() > 0.001));
            for pass in actual.chunks_exact(frames) {
                for (value, reference) in pass.iter().zip(&expected) {
                    assert!((value - reference).abs() < 0.000_01, "{speed}× offset {offset}");
                }
            }
            let mut seek = make(true);
            let frame = frames / 3;
            seek.try_seek(Duration::from_secs_f64(frame as f64 / f64::from(seek.sample_rate().get()))).unwrap();
            for (value, reference) in seek.take(200).zip(&expected[frame..frame + 200]) {
                assert!((value - reference).abs() < 0.000_01, "seek at {speed}× offset {offset}");
            }
        }
    }
}

#[test]
fn slows_wav_to_three_quarter_tempo_without_lowering_pitch() {
    let track = tone();
    assert_eq!(track.duration(), 2.0);
    let mut playback = track.prepare(0.75, Some((0.25, 1.75))).unwrap();
    let rate = playback.sample_rate().get() as usize;
    let samples: Vec<_> = playback.by_ref().take(rate * 2).collect();
    assert_eq!(samples.len(), rate * 2);
    let crossings = samples[rate / 2..rate * 3 / 2]
        .windows(2)
        .filter(|pair| pair[0] <= 0.0 && pair[1] > 0.0)
        .count();
    assert!((435..=445).contains(&crossings), "{crossings} Hz");
}

#[test]
fn repeats_exact_pcm_boundary_and_maps_position_to_original_range() {
    let mut stream = tone().prepare(1.0, Some((0.25, 0.75))).unwrap();
    let clock = stream.clock();
    let first = stream.by_ref().take(4).collect::<Vec<_>>();
    let repeated = stream.skip(8000 - first.len()).take(4).collect::<Vec<_>>();
    assert_eq!(first, repeated);
    assert_eq!(clock.source_position(0.25), 0.5);
    assert_eq!(clock.source_position(0.5), 0.25);
    assert_eq!(clock.source_position(30.25), 0.5);
}

#[test]
fn seeking_inside_loop_keeps_the_original_repeat_boundary() {
    let track = tone();
    let mut stream = track.prepare(1.0, Some((0.25, 0.75))).unwrap();
    let expected = track
        .prepare(1.0, Some((0.25, 0.75)))
        .unwrap()
        .skip(4000)
        .take(8004)
        .collect::<Vec<_>>();
    stream.try_seek(Duration::from_secs_f64(0.25)).unwrap();
    assert_eq!(stream.take(8004).collect::<Vec<_>>(), expected);
}

#[test]
fn seeking_maps_original_seconds_to_stretched_audio() {
    let clock = PlaybackClock {
        start: 0.0,
        end: 12.0,
        output_duration: 24.0,
        looping: false,
    };
    let output = clock.output_position(4.5).unwrap();
    assert_eq!(output.as_secs_f64(), 9.0);
    assert_eq!(clock.source_position(output.as_secs_f64()), 4.5);
    for target in [-0.1, 12.0, f64::NAN] {
        assert!(clock.output_position(target).is_none());
    }
}

#[test]
fn rejects_invalid_loop_ranges_and_speed() {
    let track = tone();
    assert!(track.prepare(0.0, None).is_err());
    assert!(track.prepare(1.0, Some((0.5, 0.52))).is_err());
    assert!(track.prepare(1.0, Some((0.5, 2.1))).is_err());
}

#[test]
fn count_in_gain_is_independent_of_guitar_gain_on_tab_preview() {
    let score: stringnote_score::Score = stringnote_score::decode_json(
        br#"{"TabSections":[{"ColumnsPerBar":8,"Bars":[{"Notes":[{"Column":0,"StringIndex":0,"Fret":"5"}]}]}]}"#,
    )
    .unwrap();
    let steps = score.tab_preview(0).unwrap();
    let prepared = Playback::prepare_tab(steps, 120.0, GuitarTone::Steel).unwrap();
    let rate = prepared.sample_rate.get() as usize;
    let channels = usize::from(prepared.channels.get());
    let (output, rx) = AudioOutput::in_memory();
    let count_in_gain = Arc::new(AtomicU32::new(0.0f32.to_bits()));
    let guitar_gain = Arc::new(AtomicU32::new(0.8f32.to_bits()));
    let _playback = Playback::start_prepared_tab_with_gains(
        &output,
        prepared,
        120.0,
        false,
        Some((2, 4)),
        Some(count_in_gain),
        Some(guitar_gain),
        false,
    )
    .unwrap();
    let mut samples = rx.recv().unwrap();
    let count_in_frames = rate; // 2 beats at 120 BPM = 1.0s
    let count_in_chunk: Vec<f32> = samples.by_ref().take(count_in_frames * channels).collect();
    let guitar_chunk: Vec<f32> = samples.take((rate / 4) * channels).collect();
    assert!(
        count_in_chunk.iter().all(|s| s.abs() < 1e-5),
        "count-in should be muted when count_in_gain is 0.0"
    );
    assert!(
        guitar_chunk.iter().any(|s| s.abs() > 0.005),
        "guitar should still play when guitar_gain is 0.8"
    );
}

#[test]
fn non_looping_half_speed_backing_guide_clips_to_backing_window() {
    // 320s TAB (>5 min, so 640s at 0.5x > 10 min if unwindowed), paired with a 2.0s backing track.
    let score: stringnote_score::Score = stringnote_score::decode_json(
        br#"{"TabSections":[{"ColumnsPerBar":8,"Bars":[{"Notes":[{"Column":0,"StringIndex":0,"Fret":"5"}],"ColumnMetas":[{"Column":0,"Duration":"Whole"}]}]}]}"#,
    )
    .unwrap();
    let base_step = score.tab_preview(0).unwrap().into_iter().next().unwrap();
    let steps: Vec<_> = (0..160)
        .map(|bar| {
            let mut step = base_step.clone();
            step.bar = bar;
            step.visit = bar;
            step.quarter_beats = 4.0;
            step
        })
        .collect();
    let clock = PlaybackClock {
        start: 0.0,
        end: 2.0,
        output_duration: 4.0,
        looping: false,
    };
    let rendered = render_backing_guide(steps, 120, 0.0, 0.5, clock, GuitarTone::Steel)
        .expect("non-looping 0.5x guide clipped to backing span must not exceed cap")
        .unwrap();
    assert!(rendered.end_seconds <= 4.5);
    assert!(rendered.covers_window(0.0, 4.0));
    assert!(!rendered.covers_window(0.0, 6.0));
}

#[test]
fn start_backing_at_matches_seek_and_resets_offset_after_seek() {
    let track = tone();
    let (output, rx) = AudioOutput::in_memory();
    let (playback, started) = Playback::start_backing_at(
        &output,
        &track,
        1.0,
        Some((0.25, 1.25)),
        Some(0.75),
        0.8,
        None,
        false,
    )
    .unwrap();
    assert!((started - 0.75).abs() < 1e-6);
    assert!((playback.position() - 0.75).abs() < 0.01);
    let mut samples = rx.recv().unwrap();
    // Advance 0.25s (4000 frames @ 16 kHz) -> should reach ~1.0s
    let chunk: Vec<f32> = samples.by_ref().take(4_000).collect();
    assert_eq!(chunk.len(), 4_000);
    let pos = playback.position();
    assert!((pos - 1.0).abs() < 0.02, "expected ~1.0s after 0.25s, got {pos}");
    // Seeking afterwards resets the initial offset cleanly without double-counting.
    // Rodio's Player::try_seek blocks until the output consumer polls the queue, so
    // pump the in-memory output concurrently while seeking.
    let seek_result = std::thread::scope(|scope| {
        let drainer = scope.spawn(|| {
            let _ = samples.by_ref().take(256).count();
        });
        let result = playback.seek(0.4);
        drainer.join().unwrap();
        result
    });
    seek_result.unwrap();
    let after_seek = playback.position();
    assert!(
        (after_seek - 0.4).abs() < 0.04,
        "expected ~0.4s right after seek, got {after_seek}"
    );
}

#[test]
fn lazy_guide_slot_activates_mid_stream_without_restart() {
    let score: stringnote_score::Score = stringnote_score::decode_json(
        br#"{"TabSections":[{"ColumnsPerBar":8,"Bars":[{"Notes":[{"Column":0,"StringIndex":1,"Fret":"8"}],"ColumnMetas":[{"Column":0,"Duration":"Whole","LetRing":true}]}]}]}"#,
    )
    .unwrap();
    let steps = score.tab_editor_preview(0, None).unwrap();
    let mut stream = tone().prepare(1.0, None).unwrap();
    let rate = stream.sample_rate().get() as usize;
    let slot: SharedGuideSlot = Arc::new(OnceLock::new());
    let level = Arc::new(AtomicU32::new(0.0f32.to_bits()));
    stream.set_mix(practice_mix::BackingMix {
        backing_gain: Arc::new(AtomicU32::new(0.0f32.to_bits())),
        sync_offset: 0.0,
        bpm: 120,
        click: None,
        guide: Some((Arc::clone(&slot), Arc::clone(&level))),
    });
    // Muted + empty slot produces silence without panicking.
    assert!(stream.by_ref().take(rate / 10).all(|s| s.abs() < 1e-6));
    // Unmuting and populating the OnceLock activates guide audio seamlessly.
    let guide = render_backing_guide_window(steps, 120, 0.0, 1.0, (0.0, 2.0), GuitarTone::Electric)
        .unwrap()
        .unwrap();
    assert!(guide.covers_window(0.0, 100.0), "unclipped short tab covers any later window");
    let _ = slot.set(guide);
    level.store(0.8f32.to_bits(), Ordering::Relaxed);
    assert!(stream.take(rate / 5).any(|s| s.abs() > 0.002));
}

#[test]
fn tab_preview_starts_at_offset_and_shares_pcm_without_copy() {
    let (output, outputs) = AudioOutput::in_memory();
    let rate = 1_000u32;
    let samples: Vec<f32> = (0..2_000)
        .map(|frame| if frame < 1_000 { 0.25 } else { -0.75 })
        .collect();
    let base = PreparedTrack {
        tab_mix: None,
        channels: NonZeroU16::new(1).unwrap(),
        sample_rate: NonZeroU32::new(rate).unwrap(),
        samples: Arc::from(samples),
        start_seconds: 0.0,
        end_seconds: 2.0,
        clipped_end: false,
    };
    let shared = base.share_audio_only();
    assert!(Arc::ptr_eq(&base.samples, &shared.samples));
    let playback = Playback::create_prepared_tab_at(
        &output,
        shared,
        120.0,
        false,
        None,
        None,
        None,
        false,
        Some(1.0),
        true,
    )
    .unwrap();
    assert!(playback.is_paused());
    let cursor = playback.tab_preview_position().unwrap();
    assert!((cursor - 1.0).abs() < 0.005, "expected paused cursor at 1.0s, got {cursor}");
    playback.set_paused(false);
    let mut out = outputs.recv().unwrap();
    let first_samples: Vec<f32> = out.by_ref().take(64).collect();
    assert!(first_samples.iter().all(|&s| s < -0.4), "expected audio from 1.0s onward");
}

#[test]
fn paused_backing_seek_stays_paused_and_count_in_first_note_aligns() {
    let rate = 16_000u32;
    let frames = rate * 2;
    let pcm: Vec<u8> = (0..frames)
        .flat_map(|frame| {
            let sample: i16 = if frame < rate { 8_000 } else { -14_000 };
            sample.to_le_bytes()
        })
        .collect();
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
    let track = Track::decode(wav.into()).unwrap();

    let (output, rx) = AudioOutput::in_memory();
    let (playback, _) = Playback::start_backing_at(
        &output,
        &track,
        1.0,
        None,
        Some(0.1),
        1.0,
        None,
        true,
    )
    .unwrap();
    assert!(playback.is_paused());
    let mut samples = rx.recv().unwrap();

    // Seek while paused: pump the paused consumer concurrently so Rodio processes the seek
    // command while emitting silence and staying paused.
    let (seek_res, paused_silence) = std::thread::scope(|scope| {
        let drainer = scope.spawn(|| samples.by_ref().take(512).collect::<Vec<f32>>());
        let res = playback.seek(1.25);
        (res, drainer.join().unwrap())
    });
    seek_res.unwrap();
    assert!(playback.is_paused(), "seeking while paused must remain paused");
    assert!(
        paused_silence.iter().all(|&s| s.abs() < 1e-6),
        "paused playback must not leak audio during seek"
    );
    let pos = playback.position();
    assert!(
        (pos - 1.25).abs() < 0.04,
        "expected paused seek position near 1.25s, got {pos}"
    );

    // Resume and verify audio continues from the seek target (>= 1.0s negative waveform).
    playback.set_paused(false);
    let resumed: Vec<f32> = samples.by_ref().take(256).collect();
    assert!(
        resumed.iter().any(|&s| s < -0.25),
        "resumed playback after paused seek must render target region samples"
    );
    drop(playback);
    drop(samples);

    // Count-in first-note alignment: 4 beats at 120 BPM = 2.0s count-in precedes first note.
    let score: stringnote_score::Score = stringnote_score::decode_json(
        br#"{"TabSections":[{"ColumnsPerBar":4,"Bars":[{"Notes":[{"Column":0,"StringIndex":0,"Fret":"5"}],"ColumnMetas":[{"Column":0,"Duration":"Whole"}]}]}]}"#,
    )
    .unwrap();
    let steps = score.tab_preview(0).unwrap();
    let prepared = Playback::prepare_tab(steps, 120.0, GuitarTone::Steel).unwrap();
    let tab_rate = prepared.sample_rate.get() as usize;
    let channels = usize::from(prepared.channels.get());
    let (tab_out, tab_rx) = AudioOutput::in_memory();
    let tab_play = Playback::start_prepared_tab_with_gains(
        &tab_out,
        prepared,
        120.0,
        false,
        Some((4, 4)),
        Some(Arc::new(AtomicU32::new(0.8_f32.to_bits()))),
        Some(Arc::new(AtomicU32::new(0.8_f32.to_bits()))),
        false,
    )
    .unwrap();
    let mut tab_samples = tab_rx.recv().unwrap();
    let half_count_in = tab_rate * channels;
    let count_in_first_half: Vec<f32> = tab_samples.by_ref().take(half_count_in).collect();
    assert!(count_in_first_half.iter().any(|&s| s.abs() > 0.01), "count-in click should be audible");
    assert!(tab_play.tab_preview_position().is_none(), "cursor stays in count-in before beat 4 completes");
    let _rest_count_in: Vec<f32> = tab_samples.by_ref().take(half_count_in).collect();
    let first_note_attack: Vec<f32> = tab_samples.by_ref().take((tab_rate / 4) * channels).collect();
    assert!(
        first_note_attack.iter().any(|&s| s.abs() > 0.005),
        "first note must sound immediately after count-in ends"
    );
    assert!(tab_play.tab_preview_position().is_some());
}

#[test]
fn repeated_open_play_stop_drop_releases_all_backing_stream_threads_and_device() {
    let track = tone();
    let (output, rx) = AudioOutput::in_memory();
    let speeds = [0.75_f32, 1.0, 1.25];
    for i in 0..9 {
        let speed = speeds[i % speeds.len()];
        let (playback, _) = Playback::start_backing_at(
            &output,
            &track,
            speed,
            Some((0.2, 1.2)),
            Some(0.3),
            0.8,
            None,
            false,
        )
        .unwrap();
        let mut stream = rx.recv().unwrap();
        let pulled: Vec<f32> = stream.by_ref().take(256).collect();
        assert_eq!(pulled.len(), 256);
        drop(playback);
        drop(stream);
    }
    let deadline = std::time::Instant::now() + Duration::from_secs(3);
    while output.active_backing_streams() > 0 {
        assert!(
            std::time::Instant::now() < deadline,
            "backing decode threads leaked: {}",
            output.active_backing_streams()
        );
        std::thread::sleep(Duration::from_millis(10));
    }
    output.release_device();
    assert!(!output.has_open_device());
}

#[test]
fn p16_count_in_and_first_note_align_without_duplication_or_loop_drift() {
    let rate = 48_000_usize;
    let channels = 2_usize;
    let beat_frames = rate / 2; // 120 BPM => 0.5s = 24,000 frames per quarter beat
    let count_in_frames = beat_frames * 4; // 4/4 count-in = 96,000 frames
    let track_frames = beat_frames; // 1-beat synthetic loop track

    let mut raw = vec![0.11_f32; track_frames * channels];
    // Distinct marker on frame 0 so any 1-frame drift or duplication is immediately caught.
    raw[0] = 0.77;
    raw[1] = 0.77;
    let prepared = PreparedTrack {
        channels: NonZeroU16::new(channels as u16).unwrap(),
        sample_rate: NonZeroU32::new(rate as u32).unwrap(),
        samples: Arc::from(raw),
        start_seconds: 0.0,
        end_seconds: track_frames as f64 / rate as f64,
        clipped_end: false,
        tab_mix: None,
    };
    let (output, rx) = AudioOutput::in_memory();
    let _playback = Playback::start_prepared_tab_with_gains(
        &output,
        prepared,
        120.0,
        true,
        Some((4, 4)),
        Some(Arc::new(AtomicU32::new(1.0_f32.to_bits()))),
        Some(Arc::new(AtomicU32::new(1.0_f32.to_bits()))),
        false,
    )
    .unwrap();

    let mut stream = rx.recv().unwrap();
    let count_in_pcm: Vec<f32> = stream.by_ref().take(count_in_frames * channels).collect();
    assert_eq!(count_in_pcm.len(), count_in_frames * channels);
    // All 4 count-in beats must strike at exact beat boundaries, and beat 1 must be louder (accent).
    let beat_peak = |beat_idx: usize| -> f32 {
        let start = beat_idx * beat_frames * channels;
        let end = start + 256 * channels;
        count_in_pcm[start..end]
            .iter()
            .map(|s| s.abs())
            .fold(0.0_f32, f32::max)
    };
    assert!(beat_peak(0) > beat_peak(1), "beat 1 of count-in must be accented");
    for b in 0..4 {
        assert!(beat_peak(b) > 0.05, "count-in beat {b} missing");
    }
    // Frame 0 of cycle 1 must begin immediately at sample count_in_frames * channels (0-frame drift).
    let cycle1: Vec<f32> = stream.by_ref().take(track_frames * channels).collect();
    assert!(
        (cycle1[0] - 0.77).abs() < 1e-5 && (cycle1[1] - 0.77).abs() < 1e-5,
        "first note must start at exact frame after beat 4 without drift or duplicate click: got ({}, {})",
        cycle1[0],
        cycle1[1]
    );
    assert!(
        (cycle1[2] - 0.11).abs() < 1e-5,
        "second frame must be body sample, not duplicated attack: got {}",
        cycle1[2]
    );
    // Loop cycle 2 must start immediately on frame 0 of the track (count-in runs strictly once!).
    let cycle2_head: Vec<f32> = stream.by_ref().take(4).collect();
    assert!(
        (cycle2_head[0] - 0.77).abs() < 1e-5 && (cycle2_head[2] - 0.11).abs() < 1e-5,
        "second loop cycle must skip count-in and align at 0-frame drift: got {:?}",
        cycle2_head
    );
}

#[test]
fn b7_hundred_backing_switches_and_cancel_leave_zero_threads() {
    let track = tone();
    let (output, rx) = AudioOutput::in_memory();
    let speeds = [0.75_f32, 1.0, 1.25];
    for i in 0..100 {
        let speed = speeds[i % speeds.len()];
        let (playback, _) = Playback::start_backing_at(
            &output,
            &track,
            speed,
            Some((0.1, 0.9)),
            Some(0.2),
            0.8,
            None,
            false,
        )
        .unwrap();
        let mut stream = rx.recv().unwrap();
        // Mix active-pull and immediate-cancel drop paths to stress producer cancellation.
        if i.is_multiple_of(2) {
            let pulled: Vec<f32> = stream.by_ref().take(128).collect();
            assert_eq!(pulled.len(), 128);
        }
        drop(playback);
        drop(stream);
    }
    let deadline = std::time::Instant::now() + Duration::from_secs(5);
    while output.active_backing_streams() > 0 {
        assert!(
            std::time::Instant::now() < deadline,
            "backing decode threads leaked after 100 switches: {}",
            output.active_backing_streams()
        );
        std::thread::sleep(Duration::from_millis(10));
    }
    output.release_device();
    assert!(!output.has_open_device());
}

#[test]
#[ignore = "B7 simulated 30-min WSOLA backing loop soak (run with --release)"]
fn b7_simulated_30_min_backing_loop_soak() {
    let rate = 8_000u32;
    let frames = rate; // 1.0s synthetic WAV at 8 kHz mono
    let pcm: Vec<u8> = (0..frames)
        .flat_map(|f| {
            let s = ((f as f32 * 440.0 * std::f32::consts::TAU / rate as f32).sin() * 12_000.0) as i16;
            s.to_le_bytes()
        })
        .collect();
    let mut wav = Vec::with_capacity(44 + pcm.len());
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
    let track = Track::decode(wav.into()).unwrap();

    let (output, rx) = AudioOutput::in_memory();
    let (playback, _) = Playback::start_backing_at(
        &output,
        &track,
        0.85,
        Some((0.2, 0.7)),
        Some(0.2),
        0.8,
        None,
        false,
    )
    .unwrap();
    let mut stream = rx.recv().unwrap();
    let samples_per_min = rate as usize * 60;
    let mut total_consumed = 0usize;
    let mut non_finite = 0usize;
    let t0 = std::time::Instant::now();
    for minute in 1..=30 {
        for _ in 0..samples_per_min {
            let sample = stream.next().expect("looping backing stream must not end early");
            if !sample.is_finite() {
                non_finite += 1;
            }
            total_consumed += 1;
        }
        let pos = playback.position();
        assert!(
            pos.is_finite() && (0.19..=0.71).contains(&pos),
            "minute {minute}: loop position out of range: {pos}"
        );
        assert_eq!(output.active_backing_streams(), 1, "minute {minute}: unexpected stream thread count");
    }
    assert_eq!(non_finite, 0);
    assert_eq!(total_consumed, samples_per_min * 30);
    drop(playback);
    drop(stream);
    let deadline = std::time::Instant::now() + Duration::from_secs(3);
    while output.active_backing_streams() > 0 {
        assert!(std::time::Instant::now() < deadline, "soak backing thread leaked");
        std::thread::sleep(Duration::from_millis(10));
    }
    println!(
        "B7_RUST_30MIN_LOOP_SOAK_PASS samples={} elapsedMs={:.1}",
        total_consumed,
        t0.elapsed().as_secs_f64() * 1000.0
    );
}
