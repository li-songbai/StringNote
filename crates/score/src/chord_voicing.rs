use crate::{LyricLine, chord_transpose::Symbol};
use serde::Deserialize;
use std::{
    collections::{HashMap, HashSet},
    sync::OnceLock,
};

static CATALOG: OnceLock<HashMap<Symbol, Vec<Shape>>> = OnceLock::new();
const OPEN_MIDI: [i32; 6] = [40, 45, 50, 55, 59, 64];

#[derive(Deserialize)]
#[serde(rename_all = "PascalCase")]
struct Shape {
    id: String,
    name: String,
    #[serde(rename = "Type")]
    kind: String,
    frets: [Option<i32>; 6],
    base_fret: i32,
    barre: Option<Barre>,
}

#[derive(Deserialize)]
#[serde(rename_all = "PascalCase")]
struct Barre {
    fret: i32,
}

fn catalog() -> &'static HashMap<Symbol, Vec<Shape>> {
    CATALOG.get_or_init(|| {
        let shapes: Vec<Shape> = serde_json::from_str(include_str!("chord_catalog.json"))
            .expect("the bundled StringNote chord catalog must be valid");
        let mut result: HashMap<_, Vec<_>> = HashMap::new();
        for shape in shapes {
            let symbol = Symbol::read(&shape.name).expect("a curated shape must have a chord name");
            result.entry(symbol.catalog_key()).or_default().push(shape);
        }
        for shapes in result.values_mut() {
            shapes.sort_by_key(|shape| {
                (
                    shape.kind != "open",
                    shape.base_fret,
                    shape.id.starts_with("barre-A"),
                )
            });
            let mut seen = HashSet::new();
            shapes.retain(|shape| seen.insert(shape.frets));
            shapes.truncate(6);
        }
        result
    })
}

pub(super) fn default_shape(symbol: Symbol) -> &'static str {
    catalog()
        .get(&symbol.catalog_key())
        .and_then(|shapes| shapes.first())
        .map_or("", |shape| shape.id.as_str())
}

pub(super) fn default_frets(name: &str) -> Option<[Option<i32>; 6]> {
    let symbol = Symbol::read(name)?.catalog_key();
    catalog().get(&symbol)?.first().map(|shape| shape.frets)
}

pub(super) fn curated_frets(symbol: &Symbol) -> Vec<[Option<u8>; 6]> {
    catalog()
        .get(symbol)
        .into_iter()
        .flatten()
        .map(|shape| {
            shape
                .frets
                .map(|fret| fret.and_then(|fret| u8::try_from(fret).ok()))
        })
        .collect()
}
struct Slot {
    line: usize,
    chord: usize,
    shapes: &'static [Shape],
    symbol: Symbol,
}

pub(super) fn assign_curated_voicings(lines: &mut [LyricLine]) {
    let mut slots = Vec::new();
    for (line_index, line) in lines.iter_mut().enumerate() {
        let is_reference = line
            .other
            .get("IsReferenceLine")
            .and_then(|value| value.as_bool())
            == Some(true);
        let mut chord_order: Vec<_> = (0..line.chords.len()).collect();
        chord_order
            .sort_by_key(|&index| (line.chords[index].position, !line.chords[index].before_char));
        for index in chord_order {
            let chord = &mut line.chords[index];
            let Some(symbol) = Symbol::read(&chord.name).map(Symbol::catalog_key) else {
                continue;
            };
            let Some(shapes) = catalog().get(&symbol) else {
                continue;
            };
            if is_reference {
                if chord.shape_id.is_empty() {
                    chord.shape_id.clone_from(&shapes[0].id);
                }
            } else {
                slots.push(Slot {
                    line: line_index,
                    chord: index,
                    shapes,
                    symbol,
                });
            }
        }
    }
    if slots.is_empty() {
        return;
    }
    let mut chosen = best_path(&slots);
    unify_equal_symbols(&slots, &mut chosen);
    for (slot, candidate) in slots.iter().zip(chosen) {
        lines[slot.line].chords[slot.chord]
            .shape_id
            .clone_from(&slot.shapes[candidate].id);
    }
}

fn best_path(slots: &[Slot]) -> Vec<usize> {
    let mut states: Vec<Vec<(f64, usize)>> = Vec::with_capacity(slots.len());
    states.push(
        slots[0]
            .shapes
            .iter()
            .enumerate()
            .map(|(index, shape)| (playability(shape, index), 0))
            .collect(),
    );
    for (index, pair) in slots.windows(2).enumerate() {
        let [previous, current] = pair else {
            unreachable!()
        };
        let costs = current
            .shapes
            .iter()
            .enumerate()
            .map(|(choice, shape)| {
                let base = playability(shape, choice);
                previous
                    .shapes
                    .iter()
                    .enumerate()
                    .map(|(prior, previous_shape)| {
                        let distance = transition(previous, previous_shape, current, shape);
                        (states[index][prior].0 + distance + base, prior)
                    })
                    .min_by(|a, b| a.0.total_cmp(&b.0))
                    .expect("catalog slots contain at least one shape")
            })
            .collect();
        states.push(costs);
    }
    let last = states.last().expect("an initial row was added");
    let mut choice = last
        .iter()
        .enumerate()
        .min_by(|(_, a), (_, b)| a.0.total_cmp(&b.0))
        .expect("catalog slots contain at least one shape")
        .0;
    let mut result = Vec::with_capacity(states.len());
    for row in states.iter().rev() {
        result.push(choice);
        choice = row[choice].1;
    }
    result.reverse();
    result
}

fn unify_equal_symbols(slots: &[Slot], chosen: &mut [usize]) {
    let mut by_symbol = HashMap::new();
    let mut groups: Vec<Vec<usize>> = Vec::new();
    for (index, slot) in slots.iter().enumerate() {
        let group = *by_symbol.entry(&slot.symbol).or_insert_with(|| {
            groups.push(Vec::new());
            groups.len() - 1
        });
        groups[group].push(index);
    }
    for group in groups {
        let first = group[0];
        if group.iter().all(|&index| chosen[index] == chosen[first]) {
            continue;
        }
        let shape_cost = |index: usize, shape: &Shape| {
            group
                .iter()
                .map(|&position| {
                    let mut cost = playability(shape, index);
                    let slot = &slots[position];
                    if let Some(previous) = position.checked_sub(1)
                        && slots[previous].symbol != slot.symbol
                    {
                        let other = &slots[previous];
                        cost += transition(other, &other.shapes[chosen[previous]], slot, shape);
                    }
                    if let Some(other) = slots.get(position + 1)
                        && other.symbol != slot.symbol
                    {
                        cost += transition(slot, shape, other, &other.shapes[chosen[position + 1]]);
                    }
                    cost
                })
                .sum::<f64>()
        };
        let winner = slots[first]
            .shapes
            .iter()
            .enumerate()
            .map(|(index, shape)| (index, shape_cost(index, shape)))
            .min_by(|a, b| a.1.total_cmp(&b.1))
            .expect("catalog slots contain at least one shape")
            .0;
        for index in group {
            chosen[index] = winner;
        }
    }
}

struct Hand {
    min: i32,
    max: i32,
    open: usize,
    sounding: usize,
    bass: i32,
    anchor: i32,
    top: i32,
}

fn analyze(shape: &Shape) -> Hand {
    let mut fretted = shape
        .frets
        .iter()
        .flatten()
        .copied()
        .filter(|fret| *fret > 0);
    let min = fretted.clone().min().unwrap_or(0);
    let max = fretted
        .next()
        .map_or(0, |first| fretted.fold(first, i32::max));
    let open = shape
        .frets
        .iter()
        .flatten()
        .filter(|fret| **fret == 0)
        .count();
    let sounding = shape.frets.iter().flatten().count();
    let bass = shape.frets.iter().flatten().next().copied().unwrap_or(-1);
    let anchor = shape.barre.as_ref().map_or_else(
        || if open >= 2 && max <= 3 { 1 } else { min.max(1) },
        |barre| barre.fret,
    );
    let top = shape
        .frets
        .iter()
        .zip(OPEN_MIDI)
        .filter_map(|(fret, pitch)| fret.map(|fret| fret + pitch))
        .max()
        .unwrap_or(-1);
    Hand {
        min,
        max,
        open,
        sounding,
        bass,
        anchor,
        top,
    }
}

fn playability(shape: &Shape, index: usize) -> f64 {
    let hand = analyze(shape);
    let span = hand.max - hand.min;
    let easy = shape.kind == "open" && shape.barre.is_none() && hand.max <= 3 && span <= 2;
    let mut cost = index as f64 * 1.15
        + if easy {
            -2.4
        } else {
            f64::from(hand.anchor) * 0.42
        };
    cost += f64::from(span) * 0.85;
    if shape.barre.is_some() {
        cost += 1.0;
    }
    if span >= 3 {
        cost += match hand.min {
            1 => 6.5,
            2 => 3.0,
            _ => 0.0,
        };
    }
    if hand.bass == hand.max {
        if span >= 3 {
            cost += 5.5;
        } else if span >= 2 && hand.max >= 4 {
            cost += 4.2;
        }
    }
    if hand.open > 0 && hand.min >= 4 {
        cost += f64::from(hand.min - 2) * 3.0;
    }
    if hand.sounding < 4 {
        cost += 1.5;
    }
    if hand.open >= 2 && shape.barre.is_none() && span <= 2 {
        cost -= 0.6;
    }
    cost
}

fn transition(previous: &Slot, previous_shape: &Shape, next: &Slot, next_shape: &Shape) -> f64 {
    let weight = if previous.line == next.line {
        1.0
    } else {
        0.65
    };
    if previous.symbol == next.symbol {
        return if previous_shape.id == next_shape.id {
            0.0
        } else {
            6.0 * weight
        };
    }
    let before = analyze(previous_shape);
    let after = analyze(next_shape);
    let shift = (before.anchor - after.anchor).abs();
    let mut cost = f64::from(shift) * 1.35;
    if shift >= 5 {
        cost += f64::from(shift - 4) * 1.1;
    }
    if let (Some(old), Some(new)) = (&previous_shape.barre, &next_shape.barre) {
        cost -= match (old.fret - new.fret).abs() {
            0 => 3.2,
            1..=2 => 1.0,
            _ => 0.0,
        };
    }
    let anchors = previous_shape
        .frets
        .iter()
        .zip(&next_shape.frets)
        .filter(|(old, new)| old.is_some_and(|fret| fret > 0) && old == new)
        .count();
    cost -= anchors.min(3) as f64 * 0.75;
    if before.open > 0
        && after.open > 0
        && before.max <= 3
        && after.max <= 3
        && previous_shape.barre.is_none()
        && next_shape.barre.is_none()
    {
        cost = cost.min(0.8);
    }
    if before.top > 0 && after.top > 0 {
        cost += f64::from(((before.top - after.top).abs() - 4).max(0)) * 0.16;
    }
    cost.max(-3.5) * weight
}
