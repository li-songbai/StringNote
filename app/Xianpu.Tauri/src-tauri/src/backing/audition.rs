use super::{BackingState, validate_tone_key};
use std::sync::{Arc, atomic::Ordering};
use stringnote_audio::Playback;
use tauri::State;

#[tauri::command]
pub fn set_score_audition_volume(state: State<'_, BackingState>, volume: f32) -> Result<(), String> {
    if !volume.is_finite() || !(0.0..=1.0).contains(&volume) {
        return Err("试听音量必须在 0 到 1 之间。".into());
    }
    state.3.store(volume.to_bits(), Ordering::Relaxed);
    if volume > 0.0 {
        state.trigger_pending_guide_if_needed();
    }
    Ok(())
}

#[tauri::command(async)]
pub fn audition_score_chord(
    state: State<'_, BackingState>,
    frets: [Option<u8>; 6],
    capo: Option<&str>,
    tone: Option<&str>,
) -> Result<(), String> {
    let step = stringnote_score::chord_audition_step(frets, capo.unwrap_or_default())?;
    let key = validate_tone_key(tone.unwrap_or("steel"))?;
    state.audition_chords_for_key([step], 120, &key)
}

#[tauri::command(async)]
pub fn audition_theory_notes(
    state: State<'_, BackingState>,
    midis: Vec<u8>,
    interval_ms: u32,
    tone: Option<&str>,
) -> Result<(), String> {
    if midis.is_empty() || midis.len() > 64 {
        return Err("试听音符数量需在 1–64 之间。".into());
    }
    let key = validate_tone_key(tone.unwrap_or("steel"))?;
    let make_note = |idx: usize, pitch: u8| stringnote_score::TabPlaybackNote {
        string: (idx % 6) as u8,
        pitch: pitch.clamp(24, 108),
        link_to_next: stringnote_score::TabPlaybackLink::None,
        pitch_effect: None,
        grace: None,
        articulation: stringnote_score::TabArticulation::Normal,
        fret: None,
    };
    let steps = if interval_ms <= 60 {
        vec![stringnote_score::TabPlaybackStep {
            bar: 0,
            visit: 0,
            columns: (0.0, 1.0),
            quarter_beats: 2.4,
            notes: midis
                .into_iter()
                .enumerate()
                .map(|(i, p)| make_note(i, p))
                .collect(),
            strum_interval_ms: interval_ms.min(60) as u8,
            strum_kind: if interval_ms > 0 { stringnote_score::TabStrumKind::Down } else { stringnote_score::TabStrumKind::None },
            accent: false,
            palm_mute: false,
            let_ring: true,
            is_rest: false,
            strike: stringnote_score::TabStrike::None,
            dead_strings: 0,
        }]
    } else {
        let step_beats = (f64::from(interval_ms) / 500.0).clamp(0.14, 2.0);
        let total = midis.len();
        midis
            .into_iter()
            .enumerate()
            .map(|(i, pitch)| stringnote_score::TabPlaybackStep {
                bar: 0,
                visit: i,
                columns: (i as f64, (i + 1) as f64),
                quarter_beats: if i + 1 == total {
                    step_beats.max(1.2)
                } else {
                    step_beats
                },
                notes: vec![make_note(i, pitch)],
                strum_interval_ms: 0,
                strum_kind: stringnote_score::TabStrumKind::None,
                accent: false,
                palm_mute: false,
                let_ring: true,
                is_rest: false,
                strike: stringnote_score::TabStrike::None,
                dead_strings: 0,
            })
            .collect()
    };
    state.audition_chords_for_key(steps, 120, &key)
}

#[tauri::command]
pub fn stop_theory_audition(state: State<'_, BackingState>) -> Result<(), String> {
    state.clear_audition()
}

#[tauri::command(async)]
pub fn render_soundfont_notes(
    midis: Vec<u8>,
    tone: Option<&str>,
) -> Result<tauri::ipc::Response, String> {
    let key = validate_tone_key(tone.unwrap_or("steel"))?;
    let bytes = stringnote_audio::render_guitar_note_samples_for_key(&midis, &key)?;
    Ok(tauri::ipc::Response::new(bytes))
}

#[tauri::command(async)]
pub fn audition_score_progression(
    state: State<'_, BackingState>,
    frets: Vec<[Option<u8>; 6]>,
    capo: &str,
    tone: &str,
    bpm: i32,
) -> Result<(), String> {
    if frets.is_empty() || frets.len() > 64 {
        return Err("请选择含 1–64 个可试听和弦的歌词行。".into());
    }
    let bpm = bpm.clamp(30, 240);
    let seconds = (120.0 / f64::from(bpm)).clamp(0.65, 1.5);
    let steps = frets
        .into_iter()
        .map(|shape| {
            let mut step = stringnote_score::chord_audition_step(shape, capo)?;
            step.quarter_beats = seconds * f64::from(bpm) / 60.0;
            Ok(step)
        })
        .collect::<Result<Vec<_>, &'static str>>()?;
    let key = validate_tone_key(tone)?;
    state.audition_chords_for_key(steps, bpm, &key)
}

impl BackingState {
    #[cfg(test)]
    pub(super) fn audition_chords(
        &self,
        steps: impl IntoIterator<Item = stringnote_score::TabPlaybackStep>,
        bpm: i32,
        tone: stringnote_audio::GuitarTone,
    ) -> Result<(), String> {
        self.audition_chords_for_key(steps, bpm, tone.as_str())
    }

    pub(super) fn audition_chords_for_key(
        &self,
        steps: impl IntoIterator<Item = stringnote_score::TabPlaybackStep>,
        bpm: i32,
        tone_key: &str,
    ) -> Result<(), String> {
        let generation = self
            .2
            .lock()
            .map_err(|error| error.to_string())?
            .generation
            .advance();
        let prepared = Playback::prepare_tab_for_key(steps, f64::from(bpm), tone_key)?;
        let playback = Playback::create_prepared_tab_with_gains(
            &self.1,
            prepared,
            f64::from(bpm),
            false,
            None,
            None,
            Some(Arc::clone(&self.3)),
            false,
            true,
        )?;
        let mut slot = self.2.lock().map_err(|error| error.to_string())?;
        slot.generation.check(generation)?;
        playback.set_paused(false);
        slot.playback = Some(playback);
        Ok(())
    }
}
