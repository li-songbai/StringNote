use crate::PreparedTrack;
use rustysynth::{SoundFont, Synthesizer, SynthesizerSettings};
use std::{
    io::Cursor,
    num::{NonZeroU16, NonZeroU32},
    sync::{Arc, OnceLock},
};

const SAMPLE_RATE: u32 = 32_000;
type Bank = OnceLock<Result<Arc<SoundFont>, String>>;

#[derive(Clone, Copy, Default)]
pub enum GuitarTone {
    #[default]
    Steel,
    Nylon,
    Electric,
}

impl GuitarTone {
    fn bank(self) -> Result<(&'static Arc<SoundFont>, i32), String> {
        static STEEL: Bank = OnceLock::new();
        static NYLON: Bank = OnceLock::new();
        static ELECTRIC: Bank = OnceLock::new();
        let (cache, bytes, program): (&Bank, &[u8], i32) = match self {
            Self::Steel => (
                &STEEL,
                include_bytes!("../../../app/Xianpu.Desktop/Assets/SoundFonts/guitar_acoustic.sf2"),
                25,
            ),
            Self::Nylon => (
                &NYLON,
                include_bytes!("../../../app/Xianpu.Desktop/Assets/SoundFonts/guitar_nylon.sf2"),
                24,
            ),
            Self::Electric => (
                &ELECTRIC,
                include_bytes!(
                    "../../../app/Xianpu.Desktop/Assets/SoundFonts/guitar_electric_clean.sf2"
                ),
                27,
            ),
        };
        let bank = cache.get_or_init(|| {
            SoundFont::new(&mut Cursor::new(bytes))
                .map(Arc::new)
                .map_err(|error| error.to_string())
        });
        bank.as_ref()
            .map(|bank| (bank, program))
            .map_err(Clone::clone)
    }
}

pub(super) fn render_tab_preview(
    steps: impl IntoIterator<Item = (f64, Vec<u8>)>,
    bpm: i32,
    tone: GuitarTone,
) -> Result<PreparedTrack, String> {
    if !(24..=240).contains(&bpm) {
        return Err("节拍须在 24–240 BPM。".into());
    }
    let (bank, program) = tone.bank()?;
    let presets = bank.get_presets();
    let preset = presets
        .iter()
        .filter(|preset| (0..128).contains(&preset.get_bank_number()))
        .min_by_key(|preset| {
            (
                preset.get_patch_number() != program,
                preset.get_bank_number(),
            )
        })
        .ok_or("吉他 SoundFont 没有可用的预设。")?;
    let settings = SynthesizerSettings::new(SAMPLE_RATE as i32);
    let mut synth = Synthesizer::new(bank, &settings).map_err(|error| error.to_string())?;
    synth.process_midi_message(0, 0xB0, 0, preset.get_bank_number());
    synth.process_midi_message(0, 0xC0, preset.get_patch_number(), 0);
    let mut pcm = Vec::new();
    let mut left = [0.0; 1024];
    let mut right = [0.0; 1024];
    let mut elapsed = 0.0;
    let mut has_notes = false;
    for (beats, pitches) in steps {
        elapsed += beats * 60.0 / f64::from(bpm);
        if !beats.is_finite() || beats <= 0.0 || elapsed > 600.0 {
            return Err("六线谱试听时值无效或总长超过 10 分钟。".into());
        }
        let end = (elapsed * f64::from(SAMPLE_RATE)).round() as usize;
        let mut frames = end - pcm.len() / 2;
        if frames == 0 {
            continue;
        }
        has_notes |= !pitches.is_empty();
        synth.note_off_all(false);
        for pitch in pitches {
            synth.note_on(0, pitch.into(), 90);
        }
        while frames > 0 {
            let count = frames.min(left.len());
            synth.render(&mut left[..count], &mut right[..count]);
            pcm.extend(
                left[..count]
                    .iter()
                    .zip(&right[..count])
                    .flat_map(|(&l, &r)| [l, r]),
            );
            frames -= count;
        }
    }
    if !has_notes || pcm.is_empty() {
        return Err("当前谱段没有可试听的音符。".into());
    }
    let peak = pcm
        .iter()
        .fold(1.0_f32, |max, sample| max.max(sample.abs()));
    if peak > 1.0 {
        pcm.iter_mut().for_each(|sample| *sample /= peak);
    }
    let fade = pcm.len().min(SAMPLE_RATE as usize / 50);
    for (index, sample) in pcm.rchunks_exact_mut(2).take(fade / 2).enumerate() {
        let gain = (index * 2) as f32 / fade as f32;
        sample.iter_mut().for_each(|value| *value *= gain);
    }
    Ok(PreparedTrack {
        channels: NonZeroU16::new(2).unwrap(),
        sample_rate: NonZeroU32::new(SAMPLE_RATE).unwrap(),
        samples: pcm,
        start_seconds: 0.0,
        end_seconds: elapsed,
        looping: false,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn renders_all_bundled_guitar_tones_with_correct_timing() {
        let mut tracks = Vec::new();
        for tone in [GuitarTone::Steel, GuitarTone::Nylon, GuitarTone::Electric] {
            let preview =
                render_tab_preview([(0.5, vec![]), (0.5, vec![64, 67])], 120, tone).unwrap();
            let middle = SAMPLE_RATE as usize / 2;
            assert_eq!(preview.samples.len(), middle * 2);
            assert!(
                preview.samples[..middle]
                    .iter()
                    .all(|sample| sample.abs() < 1e-6)
            );
            assert!(
                preview.samples[middle..]
                    .iter()
                    .any(|sample| sample.abs() > 1e-3)
            );
            tracks.push(preview.samples);
        }
        assert_ne!(tracks[0], tracks[1]);
        assert_ne!(tracks[1], tracks[2]);
    }
}
