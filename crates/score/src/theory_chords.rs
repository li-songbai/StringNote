use crate::{
    chord_transpose::{SHARPS, Symbol},
    chord_voicing::curated_frets,
};
use std::collections::BTreeMap;

const QUALITIES: &[(&str, &[u8])] = &[
    ("", &[0, 4, 7]),
    ("m", &[0, 3, 7]),
    ("5", &[0, 7]),
    ("dim", &[0, 3, 6]),
    ("aug", &[0, 4, 8]),
    ("sus2", &[0, 2, 7]),
    ("sus4", &[0, 5, 7]),
    ("6", &[0, 4, 7, 9]),
    ("m6", &[0, 3, 7, 9]),
    ("6/9", &[0, 4, 7, 9, 14]),
    ("7", &[0, 4, 7, 10]),
    ("maj7", &[0, 4, 7, 11]),
    ("m7", &[0, 3, 7, 10]),
    ("m7b5", &[0, 3, 6, 10]),
    ("dim7", &[0, 3, 6, 9]),
    ("mmaj7", &[0, 3, 7, 11]),
    ("add9", &[0, 4, 7, 14]),
    ("madd9", &[0, 3, 7, 14]),
    ("add11", &[0, 4, 7, 17]),
    ("madd11", &[0, 3, 7, 17]),
    ("9", &[0, 4, 7, 10, 14]),
    ("maj9", &[0, 4, 7, 11, 14]),
    ("m9", &[0, 3, 7, 10, 14]),
    ("9sus4", &[0, 5, 7, 10, 14]),
    ("11", &[0, 4, 7, 10, 14, 17]),
    ("maj11", &[0, 4, 7, 11, 14, 17]),
    ("m11", &[0, 3, 7, 10, 14, 17]),
    ("13", &[0, 4, 7, 10, 14, 21]),
    ("maj13", &[0, 4, 7, 11, 14, 21]),
    ("m13", &[0, 3, 7, 10, 14, 17, 21]),
    ("7sus4", &[0, 5, 7, 10]),
    ("7b9", &[0, 4, 7, 10, 13]),
    ("7#9", &[0, 4, 7, 10, 15]),
    ("7b5", &[0, 4, 6, 10]),
    ("7#5", &[0, 4, 8, 10]),
];

impl crate::Score {
    /// Interpret written lyric chord names through the same interval table as
    /// fingering search. There are no lyric durations in the Score format.
    pub fn lyric_midi_pitches(&self) -> BTreeMap<String, Vec<u8>> {
        let mut result = BTreeMap::new();
        let capo = self.capo_fret();
        for chord in self.lines.iter().flat_map(|line| &line.chords) {
            if !chord.name.trim().is_empty() {
                result.entry(chord.name.clone())
                    .or_insert_with(|| lyric_symbol_pitches(&chord.name, capo));
            }
        }
        result
    }
}

fn lyric_symbol_pitches(name: &str, capo: u8) -> Vec<u8> {
    let Some(symbol) = Symbol::read(name).map(Symbol::catalog_key) else { return Vec::new(); };
    let Some((_, steps)) = QUALITIES.iter().find(|(q, _)| *q == symbol.quality) else {
        // Parsing a root doesn't establish the harmonic quality. Do not
        // export a default major triad for annotations or unsupported names.
        return Vec::new();
    };
    let root = 48 + symbol.root as u8 + capo;
    let slash = symbol.bass.filter(|&bass| bass != symbol.root);
    let mut pitches = Vec::with_capacity(steps.len() + usize::from(slash.is_some()));
    if let Some(bass) = slash {
        let down = (symbol.root + 12 - bass) % 12;
        pitches.push(root - down as u8);
    }
    pitches.extend(steps.iter().filter_map(|&interval| {
        let same_as_slash = slash.is_some_and(|bass| (symbol.root + interval as usize) % 12 == bass);
        (!same_as_slash).then_some(root + interval)
    }));
    pitches
}

type Fingering = [Option<u8>; 6];
fn mask(root: usize, steps: &[u8]) -> u16 {
    steps.iter().fold(0, |mask, step| {
        mask | (1 << ((root + usize::from(*step)) % 12))
    })
}

pub fn identify_chord(notes: &[u8]) -> Vec<String> {
    let Some(bass) = notes
        .iter()
        .copied()
        .min()
        .map(|note| usize::from(note % 12))
    else {
        return Vec::new();
    };
    let actual = notes
        .iter()
        .fold(0_u16, |mask, note| mask | (1 << (note % 12)));
    if actual.count_ones() < 2 {
        return Vec::new();
    }
    let mut names = Vec::new();
    for root in (0..12).map(|offset| (bass + offset) % 12) {
        for &(name, steps) in QUALITIES {
            if mask(root, steps) != actual {
                continue;
            }
            names.push(if root == bass {
                format!("{}{name}", SHARPS[root])
            } else {
                format!("{}{name}/{}", SHARPS[root], SHARPS[bass])
            });
        }
    }
    names
}

struct VoicingSearch {
    tuning: [u8; 6],
    wanted: u16,
    required: u16,
    bass: Option<usize>,
    root: usize,
    shapes: BTreeMap<Fingering, u16>,
}

impl VoicingSearch {
    fn scan(
        &mut self,
        choices: &[Vec<Option<u8>>; 6],
        shape: &mut Fingering,
        string: usize,
        covered: u16,
        lowest: u16,
    ) {
        if string < 6 {
            for &fret in &choices[string] {
                shape[string] = fret;
                let pitch = fret.map_or(u16::MAX, |fret| {
                    u16::from(self.tuning[string]) + u16::from(fret)
                });
                let covered = if fret.is_some() {
                    covered | (1 << (pitch % 12))
                } else {
                    covered
                };
                self.scan(choices, shape, string + 1, covered, lowest.min(pitch));
            }
            return;
        }
        if covered & self.required != self.required || lowest == u16::MAX {
            return;
        }
        let bass = usize::from(lowest % 12);
        if self.bass.is_some_and(|required| bass != required) {
            return;
        }
        let sounded = shape.iter().flatten().count() as u16;
        if sounded < 3 {
            return;
        }
        let low = shape
            .iter()
            .flatten()
            .copied()
            .filter(|&fret| fret > 0)
            .min()
            .unwrap_or(0);
        let high = shape.iter().flatten().copied().max().unwrap_or(0);
        let missing = (self.wanted & !covered).count_ones() as u16;
        let score = missing * 40
            + u16::from(high - low) * 7
            + u16::from(low) * 2
            + (6 - sounded) * 4
            + if bass == self.root { 0 } else { 30 };
        self.shapes.insert(*shape, score);
    }
}

pub fn chord_fingerings(name: &str, tuning: [u8; 6]) -> Vec<Fingering> {
    let Some(symbol) = Symbol::read(name).map(Symbol::catalog_key) else {
        return Vec::new();
    };
    let mut curated = if tuning == [40, 45, 50, 55, 59, 64] {
        curated_frets(&symbol)
    } else {
        Vec::new()
    };
    let Some((_, intervals)) = QUALITIES
        .iter()
        .find(|(quality, _)| *quality == symbol.quality)
    else {
        return curated;
    };
    let wanted = mask(symbol.root, intervals) | symbol.bass.map_or(0, |pitch| 1 << pitch);
    let mut required = wanted;
    let omit = |semitone: u8, required: &mut u16| {
        let pitch = (symbol.root + usize::from(semitone)) % 12;
        if symbol.bass != Some(pitch) {
            *required &= !(1 << pitch);
        }
    };
    if intervals.len() >= 4 && intervals.contains(&7) {
        omit(7, &mut required);
    }
    if intervals.contains(&17) && intervals.contains(&14) {
        omit(14, &mut required);
    }
    if symbol.quality == "11" {
        omit(4, &mut required);
    }
    if intervals.contains(&21) {
        if intervals.contains(&14) {
            omit(14, &mut required);
        }
        if intervals.contains(&17) {
            omit(17, &mut required);
        }
    }
    let mut search = VoicingSearch {
        tuning,
        wanted,
        required,
        bass: symbol.bass,
        root: symbol.root,
        shapes: BTreeMap::new(),
    };
    for start in 1..=17 {
        let choices = std::array::from_fn(|string| {
            let mut values = vec![None];
            for fret in std::iter::once(0).chain(start..=(start + 3).min(17)) {
                let pitch = u16::from(tuning[string]) + u16::from(fret);
                if pitch <= 127 && wanted & (1 << (pitch % 12)) != 0 {
                    values.push(Some(fret));
                }
            }
            values
        });
        search.scan(&choices, &mut [None; 6], 0, 0, u16::MAX);
    }
    let mut ranked: Vec<_> = search.shapes.into_iter().collect();
    ranked.sort_by_key(|(shape, score)| (*score, *shape));
    for (shape, _) in ranked {
        if curated.len() >= 8 {
            break;
        }
        if !curated.contains(&shape) {
            curated.push(shape);
        }
    }
    curated
}
