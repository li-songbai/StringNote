// Standalone, offline generator for the six-bar web demonstration, not part of the app.
use rodio::Source;
use std::{env, fs, io::Write, path::Path};
use stringnote_audio::{AudioOutput, GuitarTone, Playback};
use stringnote_score::PracticePack;

fn main() -> Result<(), Box<dyn std::error::Error>> {
    let args: Vec<_> = env::args().collect();
    assert_eq!(
        args.len(),
        3,
        "Expected: practice-pack.zip output-directory"
    );
    let pack = PracticePack::read(fs::File::open(&args[1])?)?;
    let dir = Path::new(&args[2]);
    let backing = pack.backing.unwrap();
    assert_eq!((backing.base_bpm, backing.sync_offset_sec), (64, 1.94));
    let (i, mut steps) = pack.score.tab_practice_sections(None)?.remove(0);
    steps.retain(|s| s.visit < 6);
    for n in 0..6 {
        assert_eq!(pack.score.tab_sections[i].playback_meter(n), (4, 4));
        let beats: f64 = steps
            .iter()
            .filter(|s| s.bar == n)
            .map(|s| s.quarter_beats)
            .sum();
        println!(
            "bar {}, beats: {}, notes: {}",
            n + 1,
            beats,
            steps
                .iter()
                .filter(|s| s.bar == n)
                .map(|s| s.notes.len())
                .sum::<usize>()
        );
        assert!((beats - 4.).abs() < 1e-7);
    }
    fs::write(dir.join("steps.json"), serde_json::to_vec_pretty(&steps)?)?;
    for bpm in [64, 48] {
        let (output, receiver) = AudioOutput::in_memory();
        let _player = Playback::preview_tab(
            &output,
            steps.clone(),
            bpm as f64,
            GuitarTone::Electric,
            false,
            None,
        )?;
        let mut audio = receiver.recv()?;
        let first = audio.next().ok_or("Missing samples")?;
        let rate = audio.sample_rate().get();
        let channels = audio.channels().get();
        println!("bpm {bpm} rate {rate} channels {channels}");
        assert_eq!(channels, 2);
        assert_eq!(rate, 48000);
        let count = 24 * 60 * rate / bpm * u32::from(channels);
        let mut raw =
            std::io::BufWriter::new(fs::File::create(dir.join(format!("clean-{bpm}.f32")))?);
        let mut source = std::iter::once(first).chain(audio);
        for _ in 0..count {
            let x = source.next().ok_or("Short MIDI render")?;
            raw.write_all(&x.to_le_bytes())?;
        }
        raw.flush()?;
    }
    Ok(())
}
