use crate::{Score, chord_voicing};
use serde::Deserialize;

pub(super) const SHARPS: [&str; 12] = [
    "C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B",
];
const FLATS: [&str; 12] = [
    "C", "Db", "D", "Eb", "E", "F", "Gb", "G", "Ab", "A", "Bb", "B",
];
const MAJOR: [&str; 12] = [
    "C", "Db", "D", "Eb", "E", "F", "F#", "G", "Ab", "A", "Bb", "B",
];
const MINOR: [&str; 12] = [
    "Cm", "C#m", "Dm", "Ebm", "Em", "Fm", "F#m", "Gm", "G#m", "Am", "Bbm", "Bm",
];
const FLAT_KEYS: [&str; 12] = [
    "F", "Bb", "Eb", "Ab", "Db", "Gb", "Dm", "Gm", "Cm", "Fm", "Bbm", "Ebm",
];

#[derive(Deserialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum Transpose {
    Semitones { amount: i32 },
    Keys { from_key: String, to_key: String },
}

struct Key {
    pitch: usize,
    minor: bool,
    name: String,
}

#[derive(Clone, Eq, Hash, PartialEq)]
pub(super) struct Symbol {
    pub root: usize,
    pub quality: String,
    pub bass: Option<usize>,
}

impl Symbol {
    pub(super) fn read(raw: &str) -> Option<Self> {
        let name = normalize(raw);
        let (root, tail) = note_prefix(&name)?;
        let (quality, bass) = tail
            .rsplit_once('/')
            .and_then(|(quality, bass)| {
                let (pitch, remainder) = note_prefix(bass)?;
                remainder.is_empty().then_some((quality, Some(pitch)))
            })
            .unwrap_or((tail, None));
        if quality.contains(['\r', '\n']) {
            return None;
        }
        Some(Self {
            root,
            quality: normalize_quality(quality.trim()),
            bass,
        })
    }

    pub(super) fn catalog_key(mut self) -> Self {
        let lower = self
            .quality
            .to_ascii_lowercase()
            .replace("m7-5", "m7b5");
        self.quality = match lower.as_str() {
            "sus" => "sus4".into(),
            "ø" | "ø7" => "m7b5".into(),
            "°" => "dim".into(),
            "°7" => "dim7".into(),
            "m7-4" | "m7add4" | "m7add11" | "m7(11)" => "m11".into(),
            "add4" => "add11".into(),
            "madd4" => "madd11".into(),
            "69" => "6/9".into(),
            "7-9" => "7b9".into(),
            "7+9" => "7#9".into(),
            "7-5" => "7b5".into(),
            "7+5" => "7#5".into(),
            _ => lower,
        };
        self
    }

    pub(super) fn shifted(&self, amount: i32, flats: bool) -> String {
        let names = if flats { &FLATS } else { &SHARPS };
        let mut name = format!("{}{}", names[shift_pitch(self.root, amount)], self.quality);
        if let Some(bass) = self.bass {
            name.push('/');
            name.push_str(names[shift_pitch(bass, amount)]);
        }
        name
    }
}

pub(super) fn concert_key(played: &str, original: &str, capo: u8) -> String {
    if let Some(key) = read_key(played) {
        let pitch = shift_pitch(key.pitch, i32::from(capo));
        if capo == 0 {
            key.name
        } else if key.minor {
            MINOR[pitch].into()
        } else {
            MAJOR[pitch].into()
        }
    } else {
        read_key(original).map_or_else(String::new, |key| key.name)
    }
}

impl Score {
    pub fn transpose(&mut self, edit: Transpose) -> Result<(), &'static str> {
        let (amount, target, flats) = match edit {
            Transpose::Semitones { amount } => {
                let base = if !self.selected_key.trim().is_empty() {
                    self.selected_key.as_str()
                } else {
                    if self.original_key.trim().is_empty() {
                        "C"
                    } else {
                        self.original_key.as_str()
                    }
                };
                let target = if let Some(key) = read_key(base) {
                    let pitch = shift_pitch(key.pitch, amount);
                    if key.minor {
                        MINOR[pitch]
                    } else {
                        MAJOR[pitch]
                    }
                    .to_owned()
                } else {
                    base.to_owned()
                };
                let flats = prefers_flats(&target);
                (amount, target, flats)
            }
            Transpose::Keys { from_key, to_key } => {
                let from =
                    read_key(&from_key).ok_or("原和弦调无效，请输入 C、F# 或 Am 这样的调名。")?;
                let to =
                    read_key(&to_key).ok_or("目标选调无效，请输入 C、F# 或 Am 这样的调名。")?;
                let flats = prefers_flats(&to.name);
                (to.pitch as i32 - from.pitch as i32, to.name, flats)
            }
        };

        let mut changed = false;
        for chord in self.lines.iter_mut().flat_map(|line| &mut line.chords) {
            let Some(symbol) = Symbol::read(&chord.name) else {
                continue;
            };
            let shifted = symbol.shifted(amount, flats);
            if chord.name != shifted {
                chord.name = shifted;
                // A spelling-only change keeps the sounding pitches and the chosen grip.
                if amount.rem_euclid(12) != 0 || !chord.shape_id.starts_with("pinned:") {
                    chord.shape_id.clear();
                }
                changed = true;
            }
        }
        if changed {
            chord_voicing::assign_curated_voicings(&mut self.lines);
        }
        self.selected_key = target;
        Ok(())
    }
}

fn shift_pitch(pitch: usize, amount: i32) -> usize {
    (pitch + amount.rem_euclid(12) as usize) % 12
}

fn read_key(raw: &str) -> Option<Key> {
    let cleaned = normalize(raw);
    let raw_name = ["大调", "小调", "调"]
        .iter()
        .find_map(|suffix| cleaned.strip_suffix(suffix))
        .unwrap_or(&cleaned)
        .trim();
    let (pitch, rest) = note_prefix(raw_name)?;
    let minor = match rest {
        "" => false,
        "m" => true,
        _ => return None,
    };
    let bytes = raw_name.as_bytes();
    let name = if matches!(bytes.first(), Some(b'#' | b'b')) && bytes.len() >= 2 {
        let letter = char::from(bytes[1].to_ascii_uppercase());
        let accidental = char::from(bytes[0]);
        format!("{letter}{accidental}{rest}")
    } else {
        let mut standard = raw_name.to_owned();
        standard[..1].make_ascii_uppercase();
        standard
    };
    Some(Key { pitch, minor, name })
}

pub(super) fn normalized_key(raw: &str) -> Option<String> {
    read_key(raw).map(|key| key.name)
}

pub(super) fn prefers_flats(key: &str) -> bool {
    read_key(key).is_some_and(|key| {
        key.name.as_bytes().get(1) == Some(&b'b') || FLAT_KEYS.contains(&key.name.as_str())
    })
}

fn note_prefix(text: &str) -> Option<(usize, &str)> {
    let bytes = text.as_bytes();
    if let Some(&accidental @ (b'#' | b'b')) = bytes.first()
        && let Some(&letter) = bytes.get(1)
        && (accidental == b'#' && letter.to_ascii_uppercase().is_ascii_alphabetic()
            || accidental == b'b' && (b'A'..=b'G').contains(&letter))
    {
        let base = match letter.to_ascii_uppercase() {
            b'C' => 0,
            b'D' => 2,
            b'E' => 4,
            b'F' => 5,
            b'G' => 7,
            b'A' => 9,
            b'B' => 11,
            _ => return None,
        };
        let shift = if accidental == b'#' { 1 } else { 11 };
        return Some(((base + shift) % 12, &text[2..]));
    }
    let root = match bytes.first()?.to_ascii_uppercase() {
        b'C' => 0,
        b'D' => 2,
        b'E' => 4,
        b'F' => 5,
        b'G' => 7,
        b'A' => 9,
        b'B' => 11,
        _ => return None,
    };
    let suffix = &text[1..];
    match suffix.as_bytes().first() {
        Some(b'#') => Some(((root + 1) % 12, &suffix[1..])),
        Some(b'b') => Some(((root + 11) % 12, &suffix[1..])),
        _ => Some((root, suffix)),
    }
}

fn normalize(name: &str) -> String {
    name.trim().replace('♯', "#").replace('♭', "b")
}

fn normalize_quality(quality: &str) -> String {
    if let Some(rest) = quality.strip_prefix('M') {
        if rest.is_empty() {
            return String::new();
        }
        if ["7", "9", "11", "13"]
            .iter()
            .any(|extension| rest.starts_with(extension))
        {
            return format!("maj{rest}");
        }
    }
    let lower = quality.to_ascii_lowercase();
    for (prefix, replacement) in [
        ("maj", "maj"),
        ("min", "m"),
        ("sus", "sus"),
        ("add", "add"),
        ("dim", "dim"),
        ("aug", "aug"),
    ] {
        if lower.starts_with(prefix) {
            return format!("{replacement}{}", &quality[prefix.len()..]);
        }
    }
    quality.to_owned()
}
