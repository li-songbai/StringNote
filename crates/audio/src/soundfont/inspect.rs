use super::SAMPLE_RATE;
use rustysynth::{SoundFont, Synthesizer, SynthesizerSettings};
use serde::Serialize;
use std::sync::Arc;

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Sf2PresetInfo {
    pub bank: i32,
    pub program: i32,
    pub name: String,
    pub min_key: i32,
    pub max_key: i32,
    pub missing_guitar_notes: u8,
    pub velocity_layers: u8,
    pub silent: bool,
    pub recommended_category: Option<String>,
}

fn recommend_category(program: i32, name: &str) -> Option<String> {
    let lower = name.to_ascii_lowercase();
    if program == 24 || lower.contains("nylon") || lower.contains("classical") || lower.contains("spanish") {
        return Some("nylon".into());
    }
    if program == 25 || lower.contains("steel") || lower.contains("acoustic") || lower.contains("martin") || lower.contains("folk") {
        return Some("steel".into());
    }
    if matches!(program, 29 | 30) || lower.contains("overdrive") || lower.contains("distort") || lower.contains("crunch") || lower.contains("rock") {
        return Some("overdrive".into());
    }
    if matches!(program, 26..=28 | 31) || lower.contains("electric") || lower.contains("clean") || lower.contains("jazz") || lower.contains("strat") || lower.contains("fender") {
        return Some("electric".into());
    }
    if lower.contains("guitar") || lower.contains("gtr") {
        return Some("steel".into());
    }
    None
}

fn probe_key_peak(bank: &Arc<SoundFont>, bank_num: i32, patch_num: i32, midi: i32, velocity: i32) -> f32 {
    let mut settings = SynthesizerSettings::new(SAMPLE_RATE as i32);
    settings.enable_reverb_and_chorus = false;
    let Ok(mut synth) = Synthesizer::new(bank, &settings) else {
        return 0.0;
    };
    synth.process_midi_message(0, 0xB0, 0, bank_num);
    synth.process_midi_message(0, 0xC0, patch_num, 0);
    synth.note_on(0, midi, velocity);
    let mut left = [0.0_f32; 1024];
    let mut right = [0.0_f32; 1024];
    let mut peak = 0.0_f32;
    // Probe ~120 ms (6 * 1024 frames @ 48 kHz)
    for _ in 0..6 {
        synth.render(&mut left, &mut right);
        for (&l, &r) in left.iter().zip(&right) {
            peak = peak.max(l.abs()).max(r.abs());
        }
    }
    peak
}

/// Enumerates all playable melodic presets in an SF2 and inspects key coverage,
/// velocity layering, and audible output across the standard guitar range (MIDI 40–84).
pub fn inspect_soundfont(bank: &Arc<SoundFont>) -> Vec<Sf2PresetInfo> {
    let instruments = bank.get_instruments();
    let mut results = Vec::new();
    for preset in bank.get_presets() {
        let bank_num = preset.get_bank_number();
        if !(0..128).contains(&bank_num) {
            continue;
        }
        let program = preset.get_patch_number();
        let name = preset.get_name().trim().to_string();
        let mut min_key = 127_i32;
        let mut max_key = 0_i32;
        let mut vel_buckets = Vec::<(i32, i32)>::new();
        let mut covered = [false; 128];

        for p_region in preset.get_regions() {
            let p_lo = p_region.get_key_range_start().clamp(0, 127);
            let p_hi = p_region.get_key_range_end().clamp(0, 127);
            let inst_idx = p_region.get_instrument_id();
            let Some(inst) = instruments.get(inst_idx) else {
                continue;
            };
            for i_region in inst.get_regions() {
                let lo = p_lo.max(i_region.get_key_range_start().clamp(0, 127));
                let hi = p_hi.min(i_region.get_key_range_end().clamp(0, 127));
                if lo > hi {
                    continue;
                }
                min_key = min_key.min(lo);
                max_key = max_key.max(hi);
                for key in lo..=hi {
                    covered[key as usize] = true;
                }
                let vlo = i_region.get_velocity_range_start().clamp(0, 127);
                let vhi = i_region.get_velocity_range_end().clamp(0, 127);
                if !vel_buckets.contains(&(vlo, vhi)) {
                    vel_buckets.push((vlo, vhi));
                }
            }
        }
        if min_key > max_key {
            min_key = 0;
            max_key = 0;
        }
        let missing_guitar_notes = (40..=84)
            .filter(|&k| !covered[k as usize])
            .count()
            .min(255) as u8;

        // Probe E2 (40), G3 (55), E4 (64) to detect completely silent presets
        let probe_peak = [55, 64, 40]
            .into_iter()
            .map(|midi| probe_key_peak(bank, bank_num, program, midi, 96))
            .fold(0.0_f32, f32::max);
        let silent = probe_peak < 1e-4;
        let velocity_layers = vel_buckets.len().clamp(1, 16) as u8;

        results.push(Sf2PresetInfo {
            bank: bank_num,
            program,
            name: if name.is_empty() { format!("Preset {bank_num}:{program}") } else { name },
            min_key,
            max_key,
            missing_guitar_notes,
            velocity_layers,
            silent,
            recommended_category: recommend_category(program, preset.get_name()),
        });
    }
    results.sort_by_key(|p| (p.recommended_category.is_none(), p.bank, p.program));
    results
}
