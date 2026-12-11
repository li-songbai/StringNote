use crate::{
    Score,
    chord_transpose::{Symbol, concert_key, prefers_flats},
};
use serde::Serialize;
use serde_json::Value;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ArrangementSource {
    title: String,
    artist: String,
    concert_key: String,
    played_key: String,
    capo: u8,
    bpm: i64,
    chords: Vec<String>,
}

impl Score {
    pub fn arrangement_source(&self) -> ArrangementSource {
        let capo = self.capo_fret();
        let played = self.selected_key.trim();
        let concert = concert_key(played, &self.original_key, capo);
        let flats = prefers_flats(&concert);
        let mut chorus = false;
        let mut chorus_chords = Vec::new();
        let mut all_chords = Vec::new();
        for line in &self.lines {
            if let Some(part) = line
                .other
                .get("PartTitle")
                .and_then(Value::as_str)
                .filter(|part| !part.trim().is_empty())
            {
                let part = part.trim();
                chorus = part == "副歌"
                    || part.starts_with("副歌")
                    || part.to_ascii_lowercase().starts_with("chorus");
            }
            let mut placements: Vec<_> = line.chords.iter().collect();
            placements.sort_by_key(|chord| (chord.position, !chord.before_char));
            for chord in placements {
                let Some(symbol) = Symbol::read(&chord.name) else {
                    continue;
                };
                let chord = symbol.shifted(i32::from(capo), flats);
                if all_chords.len() < 12 && all_chords.last() != Some(&chord) {
                    all_chords.push(chord.clone());
                }
                if chorus && chorus_chords.len() < 12 && chorus_chords.last() != Some(&chord) {
                    chorus_chords.push(chord);
                }
            }
        }
        ArrangementSource {
            title: self.title.trim().into(),
            artist: self.artist().trim().into(),
            concert_key: concert,
            played_key: played.into(),
            capo,
            bpm: self.other.get("Bpm").and_then(Value::as_i64).unwrap_or(0),
            chords: if chorus_chords.len() >= 4 {
                chorus_chords
            } else {
                all_chords
            },
        }
    }
}
