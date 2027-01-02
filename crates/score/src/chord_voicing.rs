use crate::{LyricLine, chord_transpose::Symbol};
use serde::{Deserialize, Serialize};
use std::{
    collections::{HashMap, HashSet},
    sync::OnceLock,
};

static CATALOG: OnceLock<HashMap<Symbol, Vec<Shape>>> = OnceLock::new();
const OPEN_MIDI: [i32; 6] = [40, 45, 50, 55, 59, 64];

pub fn chord_audition_step(
    frets: [Option<u8>; 6],
    capo: &str,
) -> Result<crate::TabPlaybackStep, &'static str> {
    if frets.iter().flatten().any(|&fret| fret > 36) {
        return Err("试听指法的品位无效。");
    }
    let capo = i32::from(crate::parse_capo(capo));
    let notes: Vec<_> = frets
        .into_iter()
        .zip(OPEN_MIDI)
        .enumerate()
        .filter_map(|(string, (fret, open))| {
            fret.map(|fret| crate::TabPlaybackNote {
                string: (5 - string) as u8,
                pitch: (open + i32::from(fret) + capo) as u8,
                link_to_next: crate::TabPlaybackLink::None,
                pitch_effect: None,
                grace: None,
                articulation: crate::TabArticulation::Normal,
                fret: Some(fret),
            })
        })
        .collect();
    if notes.is_empty() {
        return Err("这个指法没有可试听的音。");
    }
    Ok(crate::TabPlaybackStep {
        bar: 0,
        visit: 0,
        columns: (0.0, 1.0),
        quarter_beats: 2.0,
        notes,
        strum_interval_ms: 18,
        strum_kind: crate::TabStrumKind::Down,
        accent: false,
        palm_mute: false,
        let_ring: true,
        is_rest: false,
        strike: crate::TabStrike::None,
        dead_strings: 0,
    })
}

#[derive(Deserialize)]
#[serde(rename_all = "PascalCase")]
struct Shape {
    id: String,
    name: String,
    #[serde(rename = "Type")]
    kind: String,
    frets: [Option<i32>; 6],
    #[serde(default)]
    fingers: [u8; 6],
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

/// A chord placement can carry its own frets and fingers in the existing
/// ShapeId string, independently of the mutable song and library palettes.
pub(super) fn pinned_fingering_id(
    frets: [Option<u8>; 6],
    fingers: [u8; 6],
) -> Result<String, &'static str> {
    if frets.iter().all(Option::is_none) || frets.iter().flatten().any(|&f| f > 36)
        || fingers.iter().any(|&f| f > 4)
    {
        return Err("至少保留一根发声弦，品位须在 0–36，指法编号须在 0–4。");
    }
    let fret_spec = frets.map(|f| f.map_or("x".into(), |f| f.to_string())).join("-");
    let finger_spec: String = frets.into_iter().zip(fingers).map(|(fret, finger)| {
        char::from(b'0' + if fret.is_some_and(|fret| fret > 0) { finger } else { 0 })
    }).collect();
    Ok(format!("pinned:{fret_spec}:{finger_spec}"))
}

fn pinned_chord_fingering(id: &str) -> Option<[Option<u8>; 6]> {
    let (frets, fingers) = id.strip_prefix("pinned:")?.split_once(':')?;
    if fingers.len() != 6 || !fingers.bytes().all(|b| (b'0'..=b'4').contains(&b)) {
        return None;
    }
    let mut parts = frets.split('-');
    let mut values = [None; 6];
    for value in &mut values {
        let part = parts.next()?;
        if part != "x" {
            let fret: u8 = part.parse().ok()?;
            if fret > 36 || fret.to_string() != part {
                return None;
            }
            *value = Some(fret);
        }
    }
    (parts.next().is_none() && values.iter().any(Option::is_some)).then_some(values)
}

pub fn saved_chord_fingering(name: &str, id: &str) -> Option<[Option<u8>; 6]> {
    if id.starts_with("pinned:") {
        return pinned_chord_fingering(id);
    }
    if id.starts_with("generated:") {
        return score_chord_voicings(name).into_iter().find(|shape| shape.id == id).map(|shape| shape.frets);
    }
    let symbol = Symbol::read(name)?.catalog_key();
    let shape = catalog()
        .get(&symbol)?
        .iter()
        .find(|shape| shape.id == id)?;
    Some(
        shape
            .frets
            .map(|fret| fret.and_then(|fret| u8::try_from(fret).ok())),
    )
}

#[derive(Serialize)]
pub struct ChordVoicing {
    pub id: String,
    pub frets: [Option<u8>; 6],
    pub fingers: [u8; 6],
    #[serde(skip_serializing_if = "Option::is_none")]
    pub family: Option<&'static str>,
}

pub fn score_chord_voicings(name: &str) -> Vec<ChordVoicing> {
    let Some(symbol) = Symbol::read(name).map(Symbol::catalog_key) else {
        return Vec::new();
    };
    let mut choices: Vec<_> = catalog()
        .get(&symbol)
        .into_iter()
        .flatten()
        .map(|shape| ChordVoicing {
            id: shape.id.clone(),
            frets: shape
                .frets
                .map(|fret| fret.and_then(|fret| u8::try_from(fret).ok())),
            fingers: shape.fingers,
            family: None,
        })
        .collect();
    for (family, frets) in caged_shapes(&symbol) {
        if let Some(choice) = choices.iter_mut().find(|choice| choice.frets == frets) {
            choice.family = Some(family);
        } else {
            choices.push(generated_shape(frets, Some(family)));
        }
    }
    if choices.len() < 6 {
        for frets in crate::chord_fingerings(name, [40, 45, 50, 55, 59, 64]) {
            if choices.iter().any(|choice| choice.frets == frets) {
                continue;
            }
            choices.push(generated_shape(frets, None));
            if choices.len() == 6 {
                break;
            }
        }
    }
    // Preserve previously available generated choices: saved scores may reference them.
    if symbol.quality == "7" && symbol.bass.is_none() {
        for (family, open_root, template) in [
            ("A", 9, [-1_i8, 0, 2, 0, 2, 0]),
            ("E", 4, [0, 2, 0, 1, 0, 0]),
        ] {
            let shift = ((symbol.root + 12 - open_root) % 12) as u8;
            let frets = template.map(|fret| u8::try_from(fret).ok().map(|fret| fret + shift));
            if let Some(choice) = choices.iter_mut().find(|choice| choice.frets == frets) {
                choice.family = Some(family);
            } else {
                choices.push(generated_shape(frets, Some(family)));
            }
        }
    }
    // Short, root-position grips. Keep existing shape IDs and defaults intact.
    let easy = match name.trim() {
        "G" => Some(([3, -1, 0, 0, 0, -1], [3, 0, 0, 0, 0, 0])),
        "F" => Some(([-1, -1, 3, 2, 1, -1], [0, 0, 3, 2, 1, 0])),
        "C" => Some(([-1, 3, 2, 0, 1, -1], [0, 3, 2, 0, 1, 0])),
        "Em" => Some(([0, 2, 2, 0, -1, -1], [0, 2, 3, 0, 0, 0])),
        "Am" => Some(([-1, 0, 2, 2, 1, -1], [0, 0, 2, 3, 1, 0])),
        "G/B" => Some(([-1, 2, 0, 0, 0, 3], [0, 1, 0, 0, 0, 3])),
        _ => None,
    };
    if let Some((pattern, fingers)) = easy {
        let frets = pattern.map(|n| u8::try_from(n).ok());
        if !choices.iter().any(|choice| choice.frets == frets) {
            let mut shape = generated_shape(frets, None);
            shape.fingers = fingers;
            choices.push(shape);
        }
    }
    choices
}

fn caged_shapes(symbol: &Symbol) -> impl Iterator<Item = (&'static str, [Option<u8>; 6])> {
    // Open-position templates from the low E string to the high E string. -1 means muted.
    const FORMS: [(&str, usize, [i8; 6], [i8; 6]); 5] = [
        ("C", 0, [-1, 3, 2, 0, 1, 0], [-1, 3, 1, 0, 1, -1]),
        ("A", 9, [-1, 0, 2, 2, 2, 0], [-1, 0, 2, 2, 1, 0]),
        ("G", 7, [3, 2, 0, 0, 0, 3], [3, 1, 0, 0, 3, 3]),
        ("E", 4, [0, 2, 2, 1, 0, 0], [0, 2, 2, 0, 0, 0]),
        ("D", 2, [-1, -1, 0, 2, 3, 2], [-1, -1, 0, 2, 3, 1]),
    ];
    let quality = symbol.quality.as_str();
    let enabled = symbol.bass.is_none() && matches!(quality, "" | "m");
    let root = symbol.root;
    let minor = quality == "m";
    FORMS.into_iter().filter_map(move |(family, open_root, major, minor_form)| {
        if !enabled {
            return None;
        }
        let shift = ((root + 12 - open_root) % 12) as u8;
        let template = if minor { minor_form } else { major };
        Some((family, template.map(|fret| u8::try_from(fret).ok().map(|fret| fret + shift))))
    })
}

fn generated_shape(frets: [Option<u8>; 6], family: Option<&'static str>) -> ChordVoicing {
    let id = frets.map(|fret| fret.map_or("x".into(), |fret| fret.to_string())).join("-");
    ChordVoicing { id: format!("generated:{id}"), frets, fingers: [0; 6], family }
}

#[cfg(test)]
#[test]
fn standard_triads_have_five_caged_families() {
    let tuning = [40, 45, 50, 55, 59, 64];
    for root in crate::chord_transpose::SHARPS {
        for quality in ["", "m"] {
            let name = format!("{root}{quality}");
            let symbol = Symbol::read(&name).unwrap();
            let choices = score_chord_voicings(&name);
            assert!(choices.len() >= 6, "{name}");
            let families: Vec<_> = choices.iter().filter(|shape| shape.family.is_some()).collect();
            assert_eq!(families.len(), 5, "{name}");
            for shape in families {
                let pitches = shape.frets.iter().zip(tuning).fold(0_u16, |mask, (fret, open)| {
                    fret.map_or(mask, |fret| mask | (1 << ((open + fret) % 12)))
                });
                let third = if quality == "m" { 3 } else { 4 };
                let expected = [0, third, 7].into_iter().fold(0_u16, |mask, interval| {
                    mask | (1 << ((symbol.root + interval) % 12))
                });
                assert_eq!(pitches, expected, "{name} {:?}", shape.family);
            }
        }
    }
}

#[cfg(test)]
#[test]
fn dominant_sevenths_have_movable_a_and_e_shapes() {
    for root in crate::chord_transpose::SHARPS {
        let name = format!("{root}7");
        let symbol = Symbol::read(&name).unwrap();
        let choices = score_chord_voicings(&name);
        for family in ["A", "E"] {
            let shape = choices.iter().find(|shape| shape.family == Some(family)).unwrap();
            let pitches: HashSet<_> = shape.frets.into_iter().zip(OPEN_MIDI)
                .filter_map(|(fret, open)| fret.map(|fret| (open + i32::from(fret)) % 12))
                .collect();
            let expected = [0, 4, 7, 10].map(|offset| ((symbol.root + offset) % 12) as i32);
            assert_eq!(pitches, HashSet::from(expected), "{name}: {family}");
            assert_eq!(saved_chord_fingering(&name, &shape.id), Some(shape.frets));
        }
    }
    let c7 = score_chord_voicings("C7");
    assert_eq!(c7[0].id, "C7");
    assert_eq!(c7.iter().find(|shape| shape.family == Some("A")).unwrap().frets,
        [None, Some(3), Some(5), Some(3), Some(5), Some(3)]);
    for name in ["C7/E", "Cmaj7", "Cm7"] {
        assert!(score_chord_voicings(name).iter().all(|shape| shape.family.is_none()));
    }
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
            if chord.shape_id.starts_with("custom:") || chord.shape_id.starts_with("pinned:") {
                continue;
            }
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

#[cfg(test)]
#[test]
fn compact_grips_and_bass_walk_are_playable() {
    for name in ["G", "F", "C", "Am", "Em"] {
        assert!(score_chord_voicings(name).iter().any(|v|
            v.frets.iter().flatten().count() <= 5 && v.frets.iter().flatten().all(|n| *n <= 3)));
    }
    for name in ["G/B", "D/F#", "C/E", "Gadd9", "Gsus4", "Gmaj7"] {
        let options = score_chord_voicings(name);
        assert!(!options.is_empty(), "{name}");
        if name == "G/B" {
            let bass = options[0].frets.iter().zip([40, 45, 50, 55, 59, 64])
                .filter_map(|(f, open)| f.map(|n| open + n)).min().unwrap();
            assert_eq!(bass % 12, 11);
        }
    }
}
