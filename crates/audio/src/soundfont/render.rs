use super::{
    BEND_RANGE, ResolvedTone, SAMPLE_RATE,
    performance::{
        PerformanceTracker, compute_note_velocity, effective_sounding_pitch,
        effective_strum_interval_frames, resolve_key_and_counter_bend, should_release_before_step,
        string_timbre_profile,
    },
    soft_limit,
    voice::{PitchMotion, StringSynth, StringVoice, bend, release},
};
use crate::{
    PreparedTrack,
    dsp::{PerformanceSpec, SustainMode, ToneDspProcessor},
    tab_expression::{mix_strike, pitch_at},
};
use rustysynth::{SoundFont, SynthesizerSettings};
use std::{
    num::{NonZeroU16, NonZeroU32},
    sync::Arc,
};
use stringnote_score::{TabArticulation, TabPlaybackLink, TabPlaybackStep, TabStrike};

pub(super) struct DryStageOutput {
    pub(super) pcm: Vec<f32>,
    pub(super) strikes: Vec<(usize, TabStrike)>,
    pub(super) retained_start: usize,
    pub(super) first: usize,
    pub(super) last: usize,
    pub(super) elapsed: f64,
    pub(super) clipped_end: bool,
    pub(super) has_notes: bool,
}

/// Stage 1: Dry guitar sample synthesis with realistic per-string performance articulation.
pub fn render_tab_dry_pcm(
    steps: impl IntoIterator<Item = TabPlaybackStep>,
    bpm: f64,
    bank: &Arc<SoundFont>,
    bank_number: i32,
    patch_number: i32,
    perf: PerformanceSpec,
    enable_synth_fx: bool,
) -> Result<Vec<f32>, String> {
    let stage = synthesize_dry_stage(steps, bpm, bank, bank_number, patch_number, perf, enable_synth_fx, None, 3)?;
    if !stage.has_notes || stage.pcm.is_empty() {
        return Err("当前谱段没有可试听的音符。".into());
    }
    let mut pcm = stage.pcm;
    for (frame, strike) in stage.strikes {
        mix_strike(&mut pcm, 0, frame, SAMPLE_RATE, strike);
    }
    Ok(pcm)
}

#[allow(clippy::too_many_arguments)]
fn synthesize_dry_stage(
    steps: impl IntoIterator<Item = TabPlaybackStep>,
    bpm: f64,
    bank: &Arc<SoundFont>,
    bank_number: i32,
    patch_number: i32,
    perf: PerformanceSpec,
    enable_synth_fx: bool,
    window: Option<std::ops::Range<usize>>,
    pre_roll_secs: usize,
) -> Result<DryStageOutput, String> {
    if !(12.0..=360.0).contains(&bpm) {
        return Err("六线谱试听速度超出范围。".into());
    }
    let block_align = SynthesizerSettings::new(SAMPLE_RATE as i32).block_size;
    let mut synths: [Option<StringSynth>; 6] = std::array::from_fn(|_| None);
    let mut voices: [Option<StringVoice>; 6] = [None; 6];
    let mut tracker = PerformanceTracker::default();
    let mut pcm = Vec::new();
    let mut mix_l = [0.0_f32; 1024];
    let mut mix_r = [0.0_f32; 1024];
    let mut str_l = [0.0_f32; 1024];
    let mut str_r = [0.0_f32; 1024];
    let mut elapsed = 0.0;
    let mut timeline = 0;
    let mut has_notes = false;
    let mut clipped_end = false;
    let mut strikes = Vec::new();
    let first = window.as_ref().map_or(0, |range| range.start);
    let last = window.as_ref().map_or(usize::MAX, |range| range.end);
    let retained_start = first.saturating_sub(SAMPLE_RATE as usize * pre_roll_secs.max(3));
    let sample_rate = SAMPLE_RATE as usize;

    for step in steps {
        if timeline >= last {
            clipped_end = true;
            break;
        }
        let beats = step.quarter_beats;
        elapsed += beats * 60.0 / bpm;
        if !beats.is_finite() || beats <= 0.0 || !elapsed.is_finite() {
            return Err("六线谱试听时值无效。".into());
        }
        let step_start = timeline;
        timeline = (elapsed * f64::from(SAMPLE_RATE)).round() as usize;
        let step_end = timeline.min(last);
        let max_window_frames = sample_rate * 1_200;
        if (window.is_none() && elapsed > 600.0) || step_end.saturating_sub(first) > max_window_frames {
            return Err(if window.is_some() {
                "六线谱试听时段超过 20 分钟。".into()
            } else {
                "六线谱试听时段超过 10 分钟。".into()
            });
        }
        let frames = timeline - step_start;
        if frames == 0 {
            continue;
        }
        if step.strike != TabStrike::None && step_start.saturating_add(sample_rate / 10) > retained_start {
            strikes.push((step_start, step.strike));
        }
        has_notes |= !step.notes.is_empty() || step.strike != TabStrike::None;
        if step.notes.is_empty() && synths.iter().all(Option::is_none) {
            pcm.resize(pcm.len() + 2 * step_end.saturating_sub(step_start.max(retained_start)), 0.0);
            continue;
        }
        for (string, voice) in voices.iter_mut().enumerate() {
            if let Some(active) = *voice
                && let Some(hard_stop) =
                    should_release_before_step(active, string, &step, step_start, bpm, sample_rate, perf)
                && let Some(ss) = synths[string].as_mut()
            {
                release(&mut ss.synth, voice, hard_stop);
            }
        }
        let mut render = |synths: &mut [Option<StringSynth>; 6],
                          motions: &mut [Option<(i32, PitchMotion)>; 6],
                          mut frame: usize,
                          end: usize| {
            let block = if motions.iter().any(Option::is_some) { 64 } else { mix_l.len() };
            let end = end.min(step_end - step_start);
            while frame < end {
                let chunk = (end - frame).min(block);
                mix_l[..chunk].fill(0.0);
                mix_r[..chunk].fill(0.0);
                for (s, slot) in synths.iter_mut().enumerate() {
                    let Some(ss) = slot.as_mut() else { continue };
                    if let Some((ch, motion)) = &mut motions[s] {
                        let pitch = motion.at(frame);
                        if pitch != motion.last {
                            bend(&mut ss.synth, *ch, pitch);
                            motion.last = pitch;
                        }
                    }
                    ss.synth.render(&mut str_l[..chunk], &mut str_r[..chunk]);
                    ss.filter.process_block(&mut str_l[..chunk], &mut str_r[..chunk]);
                    for i in 0..chunk {
                        mix_l[i] += str_l[i];
                        mix_r[i] += str_r[i];
                    }
                }
                let skip = retained_start.saturating_sub(step_start + frame).min(chunk);
                pcm.extend(
                    mix_l[skip..chunk]
                        .iter()
                        .zip(&mix_r[skip..chunk])
                        .flat_map(|(&l, &r)| [l, r]),
                );
                frame += chunk;
            }
        };
        let damped = step.palm_mute || step.strike == TabStrike::Mute;
        let damp_ratio = (66 - (perf.palm_mute_depth * 24.0).round() as usize).clamp(38, 66);
        let gate = if damped {
            (frames * damp_ratio / 100)
                .clamp(sample_rate * 75 / 1000, sample_rate * 160 / 1000)
                .min(frames)
        } else {
            frames
        };
        let interval = effective_strum_interval_frames(&step, bpm, gate, sample_rate, perf, enable_synth_fx);
        let mut rendered = 0;
        let mut motions = std::array::from_fn(|_| None);
        let mut muted_strings = [false; 6];
        let total_notes = step.notes.len();

        for (index, note) in step.notes.iter().enumerate() {
            let string = usize::from(note.string);
            if string >= voices.len() {
                return Err("六线谱试听弦号无效。".into());
            }
            let is_ghost = note.articulation == TabArticulation::Ghost;
            muted_strings[string] = damped || is_ghost;
            if index > 0 && interval > 0 {
                render(&mut synths, &mut motions, rendered, rendered + interval);
                rendered += interval;
            }
            if synths[string].is_none() {
                let init_phase = (step_start + rendered) % block_align;
                synths[string] = Some(StringSynth::new(
                    bank,
                    bank_number,
                    patch_number,
                    enable_synth_fx,
                    init_phase,
                )?);
            }
            let ss = synths[string].as_mut().unwrap();
            let sounding_pitch = effective_sounding_pitch(i32::from(note.pitch), note);
            let mut key;
            let channel;
            let initial_bend;
            let mut transition = 0;
            let mut started_frame = step_start + rendered;

            match voices[string] {
                Some(active) if active.link == TabPlaybackLink::Tie && active.pitch == sounding_pitch => {
                    channel = active.channel;
                    key = active.key;
                    initial_bend = active.bend;
                    started_frame = active.started_frame;
                }
                Some(active)
                    if note.grace.is_none()
                        && matches!(
                            active.link,
                            TabPlaybackLink::Slide
                                | TabPlaybackLink::HammerOn
                                | TabPlaybackLink::PullOff
                        )
                        && (sounding_pitch - active.key).abs() <= BEND_RANGE
                        && (active.link == TabPlaybackLink::Slide
                            || perf.sustain_mode == SustainMode::StrictWritten
                            || (sounding_pitch - active.pitch).abs() <= 2) =>
                {
                    channel = active.channel;
                    key = active.key;
                    initial_bend = active.bend;
                    started_frame = active.started_frame;
                    let ms = if active.link == TabPlaybackLink::Slide { 70 } else { 12 };
                    transition = (sample_rate * ms / 1000).min((gate - rendered) / 2).max(1);
                }
                previous => {
                    let was_legato = previous.is_some_and(|v| {
                        matches!(v.link, TabPlaybackLink::HammerOn | TabPlaybackLink::PullOff)
                    });
                    release(&mut ss.synth, &mut voices[string], false);
                    let event_id = tracker.next_event();
                    let streak = tracker.track_string_pitch(string, sounding_pitch);
                    let mut vel = compute_note_velocity(&step, note, index, total_notes, event_id, perf, enable_synth_fx);
                    if was_legato {
                        vel = (f64::from(vel) * 0.68).round().max(18.0) as i32;
                    }
                    channel = ss.next_channel(previous);
                    let profile = string_timbre_profile(string, note, damped, was_legato, perf);
                    ss.filter.set_profile(profile);
                    let (resolved_key, rr_bend) = resolve_key_and_counter_bend(
                        sounding_pitch,
                        note,
                        streak,
                        event_id,
                        perf,
                        !was_legato,
                    );
                    key = resolved_key;
                    if let Some((grace, link)) = note.grace {
                        key = sounding_pitch;
                        initial_bend = f64::from((i32::from(grace) - sounding_pitch).clamp(-BEND_RANGE, BEND_RANGE));
                        let ms = match link {
                            TabPlaybackLink::HammerOn | TabPlaybackLink::PullOff => 18,
                            TabPlaybackLink::Tie => 32,
                            _ => 65,
                        };
                        transition = (sample_rate * ms / 1000).min((gate - rendered) / 2).max(1);
                    } else {
                        initial_bend = rr_bend
                            + note.pitch_effect.as_ref().map_or(0.0, |effect| pitch_at(effect, 0.0, 0.0));
                    }
                    ss.synth.process_midi_message(channel, 0xB0, 11, 127);
                    ss.synth.process_midi_message(channel, 0xB0, 10, profile.pan);
                    bend(&mut ss.synth, channel, initial_bend);
                    ss.synth.note_on(channel, key, vel.max(1));
                }
            }
            if transition > 0 || note.pitch_effect.is_some() {
                motions[string] = Some((channel, PitchMotion {
                    effect: note.pitch_effect.clone(),
                    start: rendered,
                    duration: gate - rendered,
                    base: f64::from(sounding_pitch - key),
                    origin: initial_bend,
                    transition,
                    last: initial_bend,
                }));
            }
            voices[string] = Some(StringVoice {
                channel,
                key,
                pitch: sounding_pitch,
                link: note.link_to_next,
                let_ring: step.let_ring,
                bend: initial_bend,
                started_frame,
                damped: damped || is_ghost,
            });
        }
        render(&mut synths, &mut motions, rendered, gate);
        for (string, voice) in voices.iter_mut().enumerate() {
            if muted_strings[string] {
                if let Some(ss) = synths[string].as_mut() {
                    release(&mut ss.synth, voice, true);
                }
                motions[string] = None;
            } else if let Some((_, motion)) = &motions[string]
                && let Some(voice) = voice
            {
                voice.bend = motion.last;
            }
        }
        if gate < frames {
            render(&mut synths, &mut motions, gate, frames);
        }
    }
    clipped_end |= timeline > last;
    Ok(DryStageOutput {
        pcm,
        strikes,
        retained_start,
        first,
        last,
        elapsed,
        clipped_end,
        has_notes,
    })
}

pub fn render_tab_resolved(
    steps: impl IntoIterator<Item = TabPlaybackStep>,
    bpm: f64,
    resolved: &ResolvedTone,
    window: Option<std::ops::Range<usize>>,
) -> Result<Option<PreparedTrack>, String> {
    let has_long_tail = !resolved.dsp.legacy_classic
        && !resolved.dsp.bypass
        && (resolved.dsp.reverb.mix > 0.01 || resolved.dsp.modulation.delay_mix > 0.01);
    let pre_roll_secs = if has_long_tail { 6 } else { 3 };
    let stage = synthesize_dry_stage(
        steps,
        bpm,
        &resolved.bank,
        resolved.bank_number,
        resolved.patch_number,
        resolved.performance,
        resolved.dsp.legacy_classic,
        window,
        pre_roll_secs,
    )?;
    let trim = (stage.first - stage.retained_start) * 2;
    if !stage.has_notes || stage.pcm.len() <= trim {
        return Ok(None);
    }
    let mut pcm = stage.pcm;
    let apply_dsp = if resolved.dsp.legacy_classic {
        crate::tone_shape::studio_tone() && !resolved.dsp.bypass
    } else {
        !resolved.dsp.bypass
    };
    if apply_dsp {
        if resolved.dsp.legacy_classic {
            crate::tone_shape::shape_legacy(&mut pcm, SAMPLE_RATE, resolved.category, resolved.custom_sf2, true);
        } else {
            let mut proc = ToneDspProcessor::new(
                SAMPLE_RATE,
                resolved.category,
                resolved.custom_sf2,
                &resolved.dsp,
                &resolved.dsp_assets,
                bpm as f32,
            );
            proc.set_timeline_start_frame(stage.retained_start);
            proc.process_interleaved(&mut pcm);
        }
    } else if resolved.dsp.legacy_classic && !resolved.dsp.bypass {
        crate::tone_shape::shape_legacy(&mut pcm, SAMPLE_RATE, resolved.category, resolved.custom_sf2, false);
    }
    let tone_gain = resolved.calibration.chord_gain(apply_dsp);
    if (tone_gain - 1.0).abs() > 1e-4 {
        for sample in &mut pcm {
            *sample *= tone_gain;
        }
    }
    for (frame, strike) in stage.strikes {
        mix_strike(&mut pcm, stage.retained_start, frame, SAMPLE_RATE, strike);
    }
    for sample in &mut pcm[trim..] {
        *sample = soft_limit(*sample);
    }
    if !stage.clipped_end {
        let fade = pcm.len().min(SAMPLE_RATE as usize / 50);
        for (index, sample) in pcm.rchunks_exact_mut(2).take(fade / 2).enumerate() {
            let gain = (index * 2) as f32 / fade as f32;
            sample.iter_mut().for_each(|value| *value *= gain);
        }
    }
    if trim > 0 {
        pcm.drain(..trim);
    }
    Ok(Some(PreparedTrack {
        tab_mix: None,
        channels: NonZeroU16::new(2).unwrap(),
        sample_rate: NonZeroU32::new(SAMPLE_RATE).unwrap(),
        samples: Arc::from(pcm),
        start_seconds: stage.first as f64 / f64::from(SAMPLE_RATE),
        end_seconds: if stage.clipped_end {
            stage.last as f64 / f64::from(SAMPLE_RATE)
        } else {
            stage.elapsed
        },
        clipped_end: stage.clipped_end,
    }))
}
