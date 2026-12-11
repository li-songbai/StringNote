use super::{MAX_COLUMNS, TabBar, TabColumnMeta, TabSection};
use crate::Score;
use serde_json::Value;
use std::collections::HashSet;

#[derive(Debug, PartialEq)]
pub struct TabPlaybackStep {
    pub bar: usize,
    pub quarter_beats: f64,
    pub pitches: Vec<u8>,
}

impl Score {
    pub fn tab_preview(&self, index: usize) -> Result<Vec<TabPlaybackStep>, &'static str> {
        let section = self.tab_sections.get(index).ok_or("六线谱段不存在。")?;
        let capo = self
            .other
            .get("Capo")
            .and_then(Value::as_str)
            .unwrap_or_default()
            .trim();
        let digits = capo
            .trim_start_matches(|c: char| !c.is_ascii_digit())
            .split(|c: char| !c.is_ascii_digit())
            .next()
            .unwrap_or_default();
        section.preview_steps(digits.parse::<u8>().unwrap_or(0).min(12))
    }
}

impl TabSection {
    fn preview_steps(&self, capo: u8) -> Result<Vec<TabPlaybackStep>, &'static str> {
        let mut tuning = [40_u8, 45, 50, 55, 59, 64];
        if let Some(values) = self.other.get("OpenStringMidi").and_then(Value::as_array)
            && values.len() == 6
            && values
                .iter()
                .all(|value| value.as_u64().is_some_and(|midi| midi <= 127))
        {
            for (pitch, value) in tuning.iter_mut().zip(values) {
                *pitch = value.as_u64().unwrap() as u8;
            }
        }
        let mut steps = Vec::new();
        for index in playback_order(&self.bars)? {
            let bar = &self.bars[index];
            let default = if self.columns_per_bar > 0 {
                self.columns_per_bar.clamp(4, MAX_COLUMNS)
            } else {
                8
            };
            let columns = if bar.column_count > 0 {
                bar.column_count.min(MAX_COLUMNS)
            } else {
                default
            } as usize;
            let nominal = bar
                .other
                .get("TimeSignature")
                .and_then(Value::as_str)
                .or_else(|| self.other.get("TimeSignature").and_then(Value::as_str))
                .and_then(quarter_beats)
                .unwrap_or(4.0);
            let beats = bar
                .other
                .get("PickupTicks")
                .and_then(Value::as_u64)
                .map(|ticks| ticks as f64 / 960.0)
                .filter(|beats| *beats > 0.0 && *beats < nominal)
                .unwrap_or(nominal);
            let mut pitch_grid = vec![[None; 6]; columns];
            let mut metas = vec![None; columns];
            for meta in &bar.column_metas {
                if let Some(slot) = metas.get_mut(meta.column as usize) {
                    *slot = Some(meta);
                }
            }
            for note in &bar.notes {
                let fret = note
                    .fret
                    .trim_start()
                    .split(|c: char| !c.is_ascii_digit())
                    .next()
                    .and_then(|text| text.parse::<u8>().ok())
                    .filter(|fret| *fret <= 36);
                if let (Some(fret), Some(slot)) = (fret, pitch_grid.get_mut(note.column as usize))
                    && (0..6).contains(&note.string_index)
                {
                    let string = note.string_index as usize;
                    let pitch = u16::from(tuning[5 - string]) + u16::from(capo) + u16::from(fret);
                    slot[string] = (pitch <= 127).then_some(pitch as u8);
                }
            }
            let events: Vec<_> = metas
                .iter()
                .zip(&pitch_grid)
                .enumerate()
                .filter_map(|(column, (meta, notes))| {
                    let rest = meta.is_some_and(|meta| meta.is_rest);
                    (rest || notes.iter().any(Option::is_some))
                        .then_some((column, *meta, notes, rest))
                })
                .collect();
            let column_beats = beats / columns as f64;
            let explicit: Vec<_> = events
                .iter()
                .map(|(_, meta, _, _)| meta.and_then(duration))
                .collect();
            let explicit_total: f64 = explicit.iter().flatten().sum();
            let use_explicit = events.first().is_some_and(|event| event.0 == 0)
                && explicit.iter().all(Option::is_some)
                && (beats * 0.85..=beats * 1.15).contains(&explicit_total);
            let first = events.first().map_or(columns, |event| event.0);
            push_step(&mut steps, index, first as f64 * column_beats, Vec::new());
            for (event, (column, _, notes, rest)) in events.iter().enumerate() {
                let next = events.get(event + 1).map_or(columns, |event| event.0);
                let span = (next - column) as f64 * column_beats;
                let duration = if use_explicit {
                    explicit[event].unwrap() * beats / explicit_total
                } else {
                    explicit[event].map_or(span, |value| value.min(span))
                };
                let pitches = if *rest {
                    Vec::new()
                } else {
                    notes.iter().flatten().copied().collect()
                };
                push_step(&mut steps, index, duration, pitches);
                if !use_explicit {
                    push_step(&mut steps, index, span - duration, Vec::new());
                }
            }
        }
        Ok(steps)
    }
}

fn push_step(steps: &mut Vec<TabPlaybackStep>, bar: usize, quarter_beats: f64, pitches: Vec<u8>) {
    if quarter_beats > 1e-8 {
        steps.push(TabPlaybackStep {
            bar,
            quarter_beats,
            pitches,
        });
    }
}

fn quarter_beats(meter: &str) -> Option<f64> {
    let (beats, unit) = meter.split_once('/')?;
    let beats = beats.trim().parse::<u8>().ok()?;
    let unit = unit.trim().parse::<u8>().ok()?;
    (beats > 0 && unit > 0).then(|| 4.0 * f64::from(beats) / f64::from(unit))
}

fn duration(meta: &TabColumnMeta) -> Option<f64> {
    let duration = meta.other.get("Duration")?;
    let denominator = duration.as_u64().or_else(|| match duration.as_str()? {
        "Whole" => Some(1),
        "Half" => Some(2),
        "Quarter" => Some(4),
        "Eighth" => Some(8),
        "Sixteenth" => Some(16),
        "ThirtySecond" => Some(32),
        "SixtyFourth" => Some(64),
        _ => None,
    })?;
    if !matches!(denominator, 1 | 2 | 4 | 8 | 16 | 32 | 64) {
        return None;
    }
    let dot = if flag(&meta.other, "Dotted") {
        1.5
    } else {
        1.0
    };
    let group = meta
        .other
        .get("TupletGroup")
        .and_then(Value::as_u64)
        .unwrap_or(0);
    let scale = match group {
        2 => 3.0 / 2.0,
        3 => 2.0 / 3.0,
        4 => 3.0 / 4.0,
        5..=7 => 4.0 / group as f64,
        _ => 1.0,
    };
    Some(4.0 / denominator as f64 * dot * scale)
}

fn flag(fields: &serde_json::Map<String, Value>, key: &str) -> bool {
    fields.get(key).and_then(Value::as_bool) == Some(true)
}

fn ending(bar: &TabBar) -> u64 {
    bar.other
        .get("AlternateEnding")
        .and_then(Value::as_u64)
        .unwrap_or(0)
}

fn playback_order(bars: &[TabBar]) -> Result<Vec<usize>, &'static str> {
    let mut order = Vec::new();
    let mut visited = HashSet::new();
    let (mut index, mut start, mut pass) = (0, 0, 1);
    while let Some(bar) = bars.get(index) {
        if !visited.insert((index, start, pass)) || visited.len() > 4096 {
            return Err("六线谱反复记号形成循环或超出试听容量。");
        }
        if flag(&bar.other, "RepeatStart") && pass == 1 {
            start = index;
        }
        let volta = ending(bar);
        if volta == 0 || volta == pass {
            order.push(index);
            if flag(&bar.other, "RepeatEnd") {
                let count = bar
                    .other
                    .get("RepeatCount")
                    .and_then(Value::as_u64)
                    .unwrap_or(2)
                    .clamp(2, 16);
                if pass < count {
                    pass += 1;
                    index = start;
                    continue;
                }
                pass = 1;
                start = index + 1;
            } else if volta > 0 && pass > 1 && bars.get(index + 1).map(ending) != Some(volta) {
                pass = 1;
                start = index + 1;
            }
        }
        index += 1;
    }
    Ok(order)
}
