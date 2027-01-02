use super::{
    MAX_COLUMNS, TabArticulation, TabBar, TabColumnMeta, TabPitchEffect, TabSection, TabStrike,
    TabStrumKind,
    expression::{note_articulation, pitch_effect},
};
use crate::{Score, chord_fingerings, chord_voicing::default_frets};
use serde_json::Value;
use std::collections::{HashMap, HashSet};

#[derive(Clone, Debug, PartialEq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TabPlaybackStep {
    pub bar: usize,
    pub visit: usize,
    pub columns: (f64, f64),
    pub quarter_beats: f64,
    pub notes: Vec<TabPlaybackNote>,
    pub strum_interval_ms: u8,
    #[serde(default)]
    pub strum_kind: TabStrumKind,
    pub accent: bool,
    pub palm_mute: bool,
    pub let_ring: bool,
    pub is_rest: bool,
    pub strike: TabStrike,
    pub dead_strings: u8,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, serde::Serialize)]
pub enum TabPlaybackLink {
    #[default]
    None,
    HammerOn,
    PullOff,
    Slide,
    Tie,
}

#[derive(Clone, Debug, PartialEq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TabPlaybackNote {
    pub string: u8,
    pub pitch: u8,
    pub link_to_next: TabPlaybackLink,
    pub pitch_effect: Option<TabPitchEffect>,
    pub grace: Option<(u8, TabPlaybackLink)>,
    #[serde(default)]
    pub articulation: TabArticulation,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub fret: Option<u8>,
}

pub(super) fn legacy_link(value: Option<&Value>) -> TabPlaybackLink {
    match value {
        Some(value) if value == 1 || value == "HammerOn" => TabPlaybackLink::HammerOn,
        Some(value) if value == 2 || value == "PullOff" => TabPlaybackLink::PullOff,
        Some(value) if value == 3 || value == "Slide" => TabPlaybackLink::Slide,
        Some(value) if value == 4 || value == "Tie" => TabPlaybackLink::Tie,
        _ => TabPlaybackLink::None,
    }
}

fn sanitize_step_links(steps: &mut [TabPlaybackStep]) {
    // The next note must be in this visit or the immediately following played bar.
    // A loop filter can leave gaps between original visits, even when steps are adjacent.
    let mut next = [None; 6];
    for step in steps.iter_mut().rev() {
        if step.is_rest || step.strike == TabStrike::Mute {
            next.fill(None);
            continue;
        }
        for (string, target) in next.iter_mut().enumerate() {
            if step.dead_strings & (1 << string) != 0 {
                *target = None;
            }
        }
        for note in &mut step.notes {
            let Some(target) = next.get_mut(usize::from(note.string)) else { continue };
            let valid = target.is_some_and(|(visit, pitch)| {
                visit <= step.visit + 1
                    && (note.link_to_next != TabPlaybackLink::Tie || pitch == note.pitch)
            });
            if !valid {
                note.link_to_next = TabPlaybackLink::None;
            }
            *target = Some((step.visit, note.pitch));
        }
    }
}

impl Score {
    pub fn tab_editor_preview(
        &self,
        index: usize,
        range: Option<[usize; 2]>,
    ) -> Result<Vec<TabPlaybackStep>, &'static str> {
        let mut steps = match range {
            Some([start, end]) => {
                let section = self.tab_sections.get(index).ok_or("六线谱段不存在。")?;
                if start > end || end >= section.bars.len() {
                    return Err("请选择有效的循环小节范围。");
                }
                // An explicit A–B range is a loop over written bars, not a slice of
                // the performed repeat/jump route. Whole-score playback is unchanged.
                let order: Vec<_> = (start..=end).collect();
                section.preview_steps_for_order(self.tab_preview_capo(section), &order)?
            }
            None => self.tab_preview(index)?,
        };
        sanitize_step_links(&mut steps);
        Ok(steps)
    }

    pub fn tab_loop_preview(
        &self,
        index: usize,
        [start, end]: [usize; 2],
    ) -> Result<Vec<TabPlaybackStep>, &'static str> {
        let section = self.tab_sections.get(index).ok_or("六线谱段不存在。")?;
        if start > end || end >= section.bars.len() {
            return Err("请选择有效的循环小节范围。");
        }
        let mut steps = self.tab_preview(index)?;
        steps.retain(|step| (start..=end).contains(&step.bar));
        if steps.is_empty() {
            return Err("循环范围内没有可播放的小节。");
        }
        sanitize_step_links(&mut steps);
        Ok(steps)
    }

    /// Follow the same order as the paper score: intros, attached interludes, then outros.
    /// Lyric rows themselves have no timing and are not mapped to audio here.
    pub fn tab_practice_sections(&self, section: Option<usize>) -> Result<Vec<(usize, Vec<TabPlaybackStep>)>, &'static str> {
        if let Some(index) = section {
            return Ok(vec![(index, self.tab_editor_preview(index, None)?)]);
        }
        let mut order: Vec<_> = (0..self.tab_sections.len()).collect();
        order.sort_by_key(|&index| {
            let item = &self.tab_sections[index];
            let kind = item.other.get("Kind");
            let position = item.other.get("InsertAfterLineIndex").and_then(Value::as_i64).unwrap_or(0);
            let interlude = kind.is_some_and(|kind| kind == 1 || kind == "Interlude");
            if kind.is_some_and(|kind| kind == 2 || kind == "Outro") || (interlude && position >= self.lines.len() as i64) {
                (2, 0, index)
            } else if !interlude || position < 0 {
                (0, 0, index)
            } else {
                (1, position, index)
            }
        });
        let mut sections = Vec::new();
        let mut count = 0;
        for index in order {
            if self.tab_sections[index].bars.is_empty() { continue; }
            let mut steps = self.tab_editor_preview(index, None)?;
            count += steps.len();
            if count > 100_000 { return Err("整份六线谱联动步数过多，请选择单段。"); }
            if let Some(first) = steps.first_mut() {
                if !sections.is_empty() { first.dead_strings |= 0b111111; }
                sections.push((index, steps));
            }
        }
        if sections.is_empty() { return Err("当前曲谱没有可联动的六线谱。"); }
        Ok(sections)
    }

    pub fn tab_preview(&self, index: usize) -> Result<Vec<TabPlaybackStep>, &'static str> {
        let section = self.tab_sections.get(index).ok_or("六线谱段不存在。")?;
        section.preview_steps(self.tab_preview_capo(section))
    }

    fn tab_preview_capo(&self, section: &TabSection) -> u8 {
        section.other.get("CapoFretOverride").and_then(Value::as_u64)
            .filter(|&fret| fret <= 12)
            .map_or_else(|| self.capo_fret(), |fret| fret as u8)
    }
}

impl TabSection {
    pub(super) fn original_imported_route(&self) -> Option<Vec<usize>> {
        let route = self.other.get("GpPlaybackOrder")?.as_array()?;
        let original_count = self.other.get("GpRouteBarCount")?.as_u64()?;
        if route.is_empty() || route.len() > 4096 || original_count != self.bars.len() as u64 || self.bars.iter().enumerate().any(|(index, bar)| {
            bar.other.get("GpRouteOrdinal").and_then(Value::as_u64) != Some(index as u64)
        }) {
            return None;
        }
        route.iter().map(|value| {
            let index = usize::try_from(value.as_u64()?).ok()?;
            (index < self.bars.len()).then_some(index)
        }).collect()
    }

    pub fn playback_meter(&self, index: usize) -> (u8, u8) {
        self.bars
            .get(index)
            .and_then(|bar| bar.other.get("TimeSignature"))
            .and_then(Value::as_str)
            .or_else(|| self.other.get("TimeSignature").and_then(Value::as_str))
            .and_then(playback_meter)
            .unwrap_or((4, 4))
    }

    fn preview_steps(&self, capo: u8) -> Result<Vec<TabPlaybackStep>, &'static str> {
        let order = match self.original_imported_route() {
            Some(route) => route,
            None => playback_order(&self.bars)?,
        };
        self.preview_steps_for_order(capo, &order)
    }

    fn preview_steps_for_order(&self, capo: u8, order: &[usize]) -> Result<Vec<TabPlaybackStep>, &'static str> {
        let tuning = self.open_string_midi();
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
        let mut last_note_by_string: [Option<(usize, usize)>; 6] = [None; 6];
        for (visit, &index) in order.iter().enumerate() {
            let jumps_after_bar = order.get(visit + 1).is_some_and(|&next| next != index + 1);
            let bar = &self.bars[index];
            let columns = self.columns_for(bar) as usize;
            let (beats, unit) = self.playback_meter(index);
            let nominal = 4.0 * f64::from(beats) / f64::from(unit);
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
                    let grace = note.other.get("GraceFret").and_then(Value::as_str)
                        .and_then(|fret| fret.trim().parse::<u8>().ok())
                        .filter(|&fret| fret <= 36)
                        .map(|fret| u16::from(tuning[5 - string]) + u16::from(capo) + u16::from(fret))
                        .filter(|&grace_pitch| grace_pitch <= 127 && grace_pitch != pitch)
                        .map(|grace_pitch| {
                            let link = legacy_link(note.other.get("GraceLink"));
                            (grace_pitch as u8, if link == TabPlaybackLink::None { TabPlaybackLink::Slide } else { link })
                        });
                    note_grid[column][string] = (pitch <= 127).then(|| TabPlaybackNote {
                        string: string as u8,
                        pitch: pitch as u8,
                        link_to_next: legacy_link(note.other.get("LinkToNext")),
                        grace,
                        pitch_effect: pitch_effect(
                            note.other.get("Technique"),
                            note.other.get("BendCurve"),
                        ),
                        articulation: note_articulation(note.other.get("Technique")),
                        fret: Some(fret),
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
                    let Some((interval, _, _)) = metas[column].and_then(strum) else {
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
                    for (string, slot) in note_grid[column].iter_mut().enumerate().take(strings) {
                        let low_to_high = 5 - string;
                        if let Some(fret) = frets[low_to_high] {
                            let pitch = i32::from(tuning[low_to_high]) + i32::from(capo) + fret;
                            if (0..=127).contains(&pitch) {
                                *slot = Some(TabPlaybackNote {
                                    string: string as u8,
                                    pitch: pitch as u8,
                                    link_to_next: TabPlaybackLink::None,
                                    grace: None,
                                    pitch_effect: None,
                                    articulation: TabArticulation::Normal,
                                    fret: u8::try_from(fret).ok(),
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
                let notes: Vec<_> = if *rest {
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
                    let (interval, low_to_high, kind) = strum(meta).unwrap_or_default();
                    if low_to_high {
                        step.notes.reverse();
                    }
                    step.strum_interval_ms = interval;
                    step.strum_kind = kind;
                    step.accent = flag(&meta.other, "Accent");
                    step.palm_mute = flag(&meta.other, "PalmMute");
                    step.let_ring = flag(&meta.other, "LetRing");
                }
                if let Some(step) = steps.get(previous_count) {
                    for (note_index, note) in step.notes.iter().enumerate() {
                        if let Some(last) = last_note_by_string.get_mut(usize::from(note.string)) {
                            *last = Some((previous_count, note_index));
                        }
                    }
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
            if jumps_after_bar {
                // A string's last written note need not occur in the final column or bar.
                for (step, note) in last_note_by_string.iter_mut().filter_map(Option::take) {
                    steps[step].notes[note].link_to_next = TabPlaybackLink::None;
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

fn strum(meta: &TabColumnMeta) -> Option<(u8, bool, TabStrumKind)> {
    match meta.other.get("Strum")? {
        value if value == 1 || value == "Down" => Some((11, true, TabStrumKind::Down)),
        value if value == 2 || value == "Up" => Some((9, false, TabStrumKind::Up)),
        value if value == 4 || value == "Arpeggio" => Some((26, true, TabStrumKind::Arpeggio)),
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
            strum_kind: TabStrumKind::None,
            accent: false,
            palm_mute: false,
            let_ring: false,
            is_rest: false,
            strike: TabStrike::None,
            dead_strings: 0,
        });
    }
}

fn playback_meter(meter: &str) -> Option<(u8, u8)> {
    let (beats, unit) = meter.split_once('/')?;
    let beats = beats.trim().parse::<u8>().ok()?;
    let unit = unit.trim().parse::<u8>().ok()?;
    ((1..=16).contains(&beats) && matches!(unit, 1 | 2 | 4 | 8 | 16)).then_some((beats, unit))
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

pub(super) fn flag(fields: &serde_json::Map<String, Value>, key: &str) -> bool {
    fields.get(key).and_then(Value::as_bool) == Some(true)
}

pub(super) fn ending_mask(bar: &TabBar) -> u64 {
    if let Some(mask) = bar.other.get("AlternateEndingMask").and_then(Value::as_u64)
        .filter(|mask| (1..=0xff).contains(mask))
    {
        return mask;
    }
    match bar.other.get("AlternateEnding").and_then(Value::as_u64) {
        Some(1) => 1,
        Some(2) => 2,
        _ => 0,
    }
}

pub(super) fn playback_order(bars: &[TabBar]) -> Result<Vec<usize>, &'static str> {
    let mut order = Vec::new();
    let mut visited = HashSet::new();
    let (mut index, mut start, mut pass) = (0, 0, 1);
    let mut skipped_repeat_end = false;
    while let Some(bar) = bars.get(index) {
        let volta = ending_mask(bar);
        let repeat_start = flag(&bar.other, "RepeatStart");
        let repeat_end = flag(&bar.other, "RepeatEnd");
        // On pass two, a backward repeat in the first ending is skipped.
        // Keep the pass for a contiguous second ending, but never leak it
        // into the next ordinary measure or an explicitly new repeat.
        if skipped_repeat_end && (volta == 0 || repeat_start) {
            (start, pass) = (index, 1);
            skipped_repeat_end = false;
        }
        if !visited.insert((index, start, pass, skipped_repeat_end)) || visited.len() > 4096 {
            return Err("六线谱反复记号形成循环或超出试听容量。");
        }
        if repeat_start && pass == 1 {
            start = index;
        }
        if volta == 0 || volta & (1 << (pass - 1)) != 0 {
            order.push(index);
            if repeat_end {
                skipped_repeat_end = false;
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
            } else if volta > 0 && pass > 1 && bars.get(index + 1).map_or(0, ending_mask) == 0 {
                pass = 1;
                start = index + 1;
                skipped_repeat_end = false;
            }
        } else if repeat_end {
            skipped_repeat_end = true;
        }
        index += 1;
    }
    Ok(order)
}
