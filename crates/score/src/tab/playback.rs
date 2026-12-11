use super::{
    MAX_COLUMNS, TabBar, TabColumnMeta, TabPitchEffect, TabSection, TabStrike,
    expression::pitch_effect,
};
use crate::{Score, chord_fingerings, chord_voicing::default_frets};
use serde_json::Value;
use std::collections::{HashMap, HashSet};

#[derive(Debug, PartialEq)]
pub struct TabPlaybackStep {
    pub bar: usize,
    pub visit: usize,
    pub columns: (f64, f64),
    pub quarter_beats: f64,
    pub notes: Vec<TabPlaybackNote>,
    pub strum_interval_ms: u8,
    pub accent: bool,
    pub palm_mute: bool,
    pub let_ring: bool,
    pub is_rest: bool,
    pub strike: TabStrike,
    pub dead_strings: u8,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum TabPlaybackLink {
    #[default]
    None,
    HammerOn,
    PullOff,
    Slide,
    Tie,
}

#[derive(Clone, Debug, PartialEq)]
pub struct TabPlaybackNote {
    pub string: u8,
    pub pitch: u8,
    pub link_to_next: TabPlaybackLink,
    pub pitch_effect: Option<TabPitchEffect>,
}

impl Score {
    pub fn tab_preview(&self, index: usize) -> Result<Vec<TabPlaybackStep>, &'static str> {
        let section = self.tab_sections.get(index).ok_or("六线谱段不存在。")?;
        let capo = section
            .other
            .get("CapoFretOverride")
            .and_then(Value::as_u64)
            .filter(|&fret| fret <= 12)
            .map_or_else(|| self.capo_fret(), |fret| fret as u8);
        section.preview_steps(capo)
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
        let standard_intervals = tuning
            .iter()
            .zip([40, 45, 50, 55, 59, 64])
            .all(|(&actual, standard)| i16::from(actual) - standard == i16::from(tuning[0]) - 40);
        let mut active_chord = None;
        let carried_chords: Vec<_> = self
            .bars
            .iter()
            .map(|bar| {
                let carried = active_chord;
                if let Some((_, name)) = chord_marks(bar).max_by_key(|(column, _)| *column) {
                    active_chord = Some(name);
                }
                carried
            })
            .collect();
        let mut steps = Vec::new();
        let mut shapes = HashMap::new();
        for (visit, index) in playback_order(&self.bars)?.into_iter().enumerate() {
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
            let mut note_grid: Vec<[Option<TabPlaybackNote>; 6]> =
                vec![std::array::from_fn(|_| None); columns];
            let mut dead_strings = vec![0_u8; columns];
            let mut metas = vec![None; columns];
            for meta in &bar.column_metas {
                if let Some(slot) = metas.get_mut(meta.column as usize) {
                    *slot = Some(meta);
                }
            }
            for note in &bar.notes {
                let column = note.column as usize;
                if column >= columns || !(0..6).contains(&note.string_index) {
                    continue;
                }
                let string = note.string_index as usize;
                if note.fret.trim().eq_ignore_ascii_case("x") {
                    dead_strings[column] |= 1 << string;
                    note_grid[column][string] = None;
                    continue;
                }
                let fret = note
                    .fret
                    .trim_start()
                    .split(|c: char| !c.is_ascii_digit())
                    .next()
                    .and_then(|text| text.parse::<u8>().ok())
                    .filter(|fret| *fret <= 36);
                if let Some(fret) = fret {
                    dead_strings[column] &= !(1 << string);
                    let pitch = u16::from(tuning[5 - string]) + u16::from(capo) + u16::from(fret);
                    let link_to_next = match note.other.get("LinkToNext") {
                        Some(value) if value == 1 || value == "HammerOn" => {
                            TabPlaybackLink::HammerOn
                        }
                        Some(value) if value == 2 || value == "PullOff" => TabPlaybackLink::PullOff,
                        Some(value) if value == 3 || value == "Slide" => TabPlaybackLink::Slide,
                        Some(value) if value == 4 || value == "Tie" => TabPlaybackLink::Tie,
                        _ => TabPlaybackLink::None,
                    };
                    note_grid[column][string] = (pitch <= 127).then(|| TabPlaybackNote {
                        string: string as u8,
                        pitch: pitch as u8,
                        link_to_next,
                        pitch_effect: pitch_effect(
                            note.other.get("Technique"),
                            note.other.get("BendCurve"),
                        ),
                    });
                }
            }
            {
                let mut marks = vec![None; columns];
                for (column, name) in chord_marks(bar) {
                    if let Some(mark) = marks.get_mut(column) {
                        *mark = Some(name);
                    }
                }
                let mut chord = carried_chords[index];
                for (column, mark) in marks.into_iter().enumerate() {
                    chord = mark.or(chord);
                    let Some((interval, _)) = metas[column].and_then(strum) else {
                        continue;
                    };
                    if note_grid[column].iter().any(Option::is_some) || dead_strings[column] != 0 {
                        continue;
                    }
                    let Some(name) = chord else {
                        continue;
                    };
                    let Some(frets) = *shapes.entry(name).or_insert_with(|| {
                        if standard_intervals {
                            default_frets(name).or_else(|| {
                                chord_fingerings(name, [40, 45, 50, 55, 59, 64])
                                    .first()
                                    .map(|shape| shape.map(|fret| fret.map(i32::from)))
                            })
                        } else {
                            chord_fingerings(name, tuning)
                                .first()
                                .map(|shape| shape.map(|fret| fret.map(i32::from)))
                        }
                    }) else {
                        continue;
                    };
                    let strings = if interval == 9 { 4 } else { 6 };
                    for string in 0..strings {
                        let low_to_high = 5 - string;
                        if let Some(fret) = frets[low_to_high] {
                            let pitch = i32::from(tuning[low_to_high]) + i32::from(capo) + fret;
                            if (0..=127).contains(&pitch) {
                                note_grid[column][string] = Some(TabPlaybackNote {
                                    string: string as u8,
                                    pitch: pitch as u8,
                                    link_to_next: TabPlaybackLink::None,
                                    pitch_effect: None,
                                });
                            }
                        }
                    }
                }
            }
            let events: Vec<_> = metas
                .iter()
                .zip(&note_grid)
                .enumerate()
                .filter_map(|(column, (meta, notes))| {
                    let rest = meta.is_some_and(|meta| meta.is_rest);
                    let strike = match meta.and_then(|meta| meta.other.get("Strum")) {
                        Some(value) if value == 3 || value == "Mute" => TabStrike::Mute,
                        Some(value) if value == 5 || value == "Slap" => TabStrike::Slap,
                        _ if dead_strings[column] != 0 => TabStrike::DeadString,
                        _ => TabStrike::None,
                    };
                    (rest || strike != TabStrike::None || notes.iter().any(Option::is_some))
                        .then_some((column, *meta, notes, rest, strike))
                })
                .collect();
            let column_beats = beats / columns as f64;
            let explicit: Vec<_> = events
                .iter()
                .map(|(_, meta, _, _, _)| meta.and_then(duration))
                .collect();
            let explicit_total: f64 = explicit.iter().flatten().sum();
            let use_explicit = events.first().is_some_and(|event| event.0 == 0)
                && explicit.iter().all(Option::is_some)
                && (beats * 0.85..=beats * 1.15).contains(&explicit_total);
            let first = events.first().map_or(columns, |event| event.0);
            push_step(
                &mut steps,
                index,
                visit,
                (0.0, first as f64),
                first as f64 * column_beats,
                Vec::new(),
            );
            for (event, (column, meta, notes, rest, strike)) in events.iter().enumerate() {
                let next = events.get(event + 1).map_or(columns, |event| event.0);
                let span = (next - column) as f64 * column_beats;
                let duration = if use_explicit {
                    explicit[event].unwrap() * beats / explicit_total
                } else {
                    explicit[event].map_or(span, |value| value.min(span))
                };
                let notes = if *rest {
                    Vec::new()
                } else {
                    notes.iter().flatten().cloned().collect()
                };
                let previous_count = steps.len();
                let column_start = *column as f64;
                let column_end = if use_explicit {
                    next as f64
                } else {
                    (column_start + duration / column_beats).min(next as f64)
                };
                push_step(
                    &mut steps,
                    index,
                    visit,
                    (column_start, column_end),
                    duration,
                    notes,
                );
                if let Some(step) = steps.get_mut(previous_count) {
                    step.is_rest = *rest;
                    if !*rest {
                        step.strike = *strike;
                        step.dead_strings = dead_strings[*column];
                    }
                }
                if let Some(step) = steps
                    .get_mut(previous_count)
                    .filter(|step| !step.notes.is_empty())
                    && let Some(meta) = meta
                {
                    let (interval, low_to_high) = strum(meta).unwrap_or_default();
                    if low_to_high {
                        step.notes.reverse();
                    }
                    step.strum_interval_ms = interval;
                    step.accent = flag(&meta.other, "Accent");
                    step.palm_mute = flag(&meta.other, "PalmMute");
                    step.let_ring = flag(&meta.other, "LetRing");
                }
                if !use_explicit {
                    push_step(
                        &mut steps,
                        index,
                        visit,
                        (column_end, next as f64),
                        span - duration,
                        Vec::new(),
                    );
                }
            }
        }
        Ok(steps)
    }
}

fn chord_marks(bar: &TabBar) -> impl Iterator<Item = (usize, &str)> {
    bar.other
        .get("ChordMarks")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter_map(|mark| {
            let column = mark.get("Column")?.as_u64()?;
            let name = mark.get("Text")?.as_str()?.trim();
            (column < MAX_COLUMNS as u64 && !name.is_empty()).then_some((column as usize, name))
        })
}

fn strum(meta: &TabColumnMeta) -> Option<(u8, bool)> {
    match meta.other.get("Strum")? {
        value if value == 1 || value == "Down" => Some((11, true)),
        value if value == 2 || value == "Up" => Some((9, false)),
        value if value == 4 || value == "Arpeggio" => Some((26, true)),
        _ => None,
    }
}

fn push_step(
    steps: &mut Vec<TabPlaybackStep>,
    bar: usize,
    visit: usize,
    columns: (f64, f64),
    quarter_beats: f64,
    notes: Vec<TabPlaybackNote>,
) {
    if quarter_beats > 1e-8 {
        steps.push(TabPlaybackStep {
            bar,
            visit,
            columns,
            quarter_beats,
            notes,
            strum_interval_ms: 0,
            accent: false,
            palm_mute: false,
            let_ring: false,
            is_rest: false,
            strike: TabStrike::None,
            dead_strings: 0,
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
