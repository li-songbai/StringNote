use crate::{ChordPlacement, Score, chord_transpose::Symbol, chord_voicing};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use unicode_segmentation::UnicodeSegmentation;

#[derive(Deserialize, Serialize)]
pub struct CustomPaletteChord {
    pub key: String,
    pub name: String,
    pub frets: Option<[Option<u8>; 6]>,
}

impl CustomPaletteChord {
    fn voicing_id(&self) -> String {
        format!("custom:{}:{}", self.key, self.name)
    }
}

fn chord_name(raw: &str) -> Result<String, &'static str> {
    let name = raw.trim().replace('♯', "#").replace('♭', "b");
    if name.is_empty() || name.chars().count() > 32 || name.chars().any(char::is_control) {
        return Err("请输入 32 字以内的和弦名称。");
    }
    Ok(name)
}

#[derive(Deserialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum ChordEdit {
    ClearAll,
    Set {
        name: String,
        position: i32,
        before_char: bool,
    },
    Remove {
        chord_index: usize,
    },
    ReplaceAll {
        chord_index: usize,
        name: String,
    },
    PasteLine {
        source_text: String,
        chords: Vec<ChordPlacement>,
        #[serde(default)]
        whole_part: bool,
    },
    SetLocalFingering {
        chord_index: usize,
        expected_name: String,
        expected_position: i32,
        expected_before_char: bool,
        expected_shape_id: String,
        frets: [Option<u8>; 6],
        fingers: [u8; 6],
    },
    SetVoicing {
        chord_index: usize,
        shape_id: String,
        all: bool,
    },
}

pub(super) fn chord_placements_for_text(
    source_text: &str,
    chords: &[ChordPlacement],
    target_text: &str,
) -> Vec<ChordPlacement> {
    let boundaries = |text: &str| {
        let mut position = 0_i32;
        let mut starts = Vec::new();
        for grapheme in text.graphemes(true) {
            starts.push(position);
            position += grapheme.encode_utf16().count() as i32;
        }
        (starts, position)
    };
    let (source, source_end) = boundaries(source_text);
    let (target, target_end) = boundaries(target_text);
    let mut mapped = BTreeMap::new();
    for mut chord in chords.iter().cloned() {
        chord.position = if source.is_empty() || target.is_empty() || chord.position >= source_end {
            target_end
        } else {
            let at = source.partition_point(|&start| start <= chord.position).saturating_sub(1);
            let scaled = (at as f64 * target.len() as f64 / source.len() as f64)
                .round_ties_even() as usize;
            target[scaled.min(target.len() - 1)]
        };
        mapped.insert((chord.position, !chord.before_char), chord);
    }
    mapped.into_values().collect()
}

impl Score {
    pub fn remove_palette_chord(&mut self, key: &str, name: &str) -> Result<(), &'static str> {
        let key = crate::chord_transpose::normalized_key(key).ok_or("调号无效。")?;
        let name = chord_name(name)?;
        let mut palette = self.custom_palette();
        let mut removed = None;
        palette.retain(|entry| {
            let matches = entry.key == key && entry.name.eq_ignore_ascii_case(&name);
            if matches { removed = Some(entry.voicing_id()); }
            !matches
        });
        if let Some(id) = removed {
            for chord in self.lines.iter_mut().flat_map(|line| &mut line.chords) {
                if chord.shape_id == id { chord.shape_id.clear(); }
            }
        }
        self.other.insert("CustomChordPalette".into(), serde_json::to_value(palette).map_err(|_| "无法保存和弦。")?);
        Ok(())
    }

    pub fn relocate_chord(
        &mut self,
        source: usize,
        index: usize,
        target: usize,
        position: i32,
        before_char: bool,
    ) -> Result<(), &'static str> {
        let editable = |line: usize| {
            self.lines.get(line).filter(|line| {
                line.other.get("IsReferenceLine").and_then(serde_json::Value::as_bool) != Some(true)
            }).ok_or("请选择可编辑的歌词行。")
        };
        let from = editable(source)?;
        let to = editable(target)?;
        if from.chords.get(index).is_none() || !to.is_chord_position(position) {
            return Err("和弦或字位无效。");
        }
        if to.chords.iter().enumerate().any(|(i, chord)| {
            (source != target || i != index)
                && chord.position == position
                && chord.before_char == before_char
        }) {
            return Err("该字位已有和弦。");
        }
        let mut chord = self.lines[source].chords.remove(index);
        chord.position = position;
        chord.before_char = before_char;
        let chords = &mut self.lines[target].chords;
        chords.push(chord);
        chords.sort_by_key(|chord| (chord.position, !chord.before_char));
        Ok(())
    }

    fn custom_palette(&self) -> Vec<CustomPaletteChord> {
        self.other
            .get("CustomChordPalette")
            .cloned()
            .and_then(|value| serde_json::from_value(value).ok())
            .unwrap_or_default()
    }

    /// Appending carries only the requested musical content. Resolve any
    /// song-local diagram references before that song's palette goes out of scope.
    pub(super) fn pin_appended_chord_fingerings(&mut self) {
        let mut source = BTreeMap::new();
        if let Some(entries) = self.other.get("CustomChordPalette").and_then(serde_json::Value::as_array) {
            for value in entries {
                let Ok(entry) = serde_json::from_value::<CustomPaletteChord>(value.clone()) else {
                    continue;
                };
                let Some(frets) = entry.frets else { continue; };
                let fingers = value.get("fingers")
                    .and_then(|values| serde_json::from_value::<[u8; 6]>(values.clone()).ok())
                    .unwrap_or([0; 6]).map(|finger| finger.min(4));
                if let Ok(id) = chord_voicing::pinned_fingering_id(frets, fingers) {
                    source.entry(entry.voicing_id()).or_insert((entry.name, id));
                }
            }
        }
        for chord in self.lines.iter_mut().flat_map(|line| &mut line.chords) {
            if chord.shape_id.starts_with("custom:") {
                // A dangling source ID must not start pointing at a different
                // same-named destination or global shape. Keep the chord label.
                if let Some((_, id)) = source.get(&chord.shape_id)
                    .filter(|(name, _)| name.eq_ignore_ascii_case(&chord.name))
                {
                    chord.shape_id.clone_from(id);
                } else {
                    chord.shape_id.clear();
                }
            }
        }
    }

    pub fn add_palette_chord(&mut self, mut entry: CustomPaletteChord) -> Result<(), &'static str> {
        entry.key = crate::chord_transpose::normalized_key(&entry.key).ok_or("调号无效。")?;
        entry.name = chord_name(&entry.name)?;
        if entry.frets.is_some_and(|frets| {
            frets.iter().all(Option::is_none) || frets.iter().flatten().any(|&fret| fret > 36)
        }) {
            return Err("指法需要至少一根发声弦，品位须在 0–36。");
        }
        let mut palette = self.custom_palette();
        if let Some(existing) = palette
            .iter_mut()
            .find(|item| item.key == entry.key && item.name.eq_ignore_ascii_case(&entry.name))
        {
            // Preserve the identifier used by existing placements.
            if entry.frets.is_some() {
                existing.frets = entry.frets;
            }
        } else {
            palette.push(entry);
        }
        self.other.insert(
            "CustomChordPalette".into(),
            serde_json::to_value(palette).map_err(|_| "无法保存和弦。")?,
        );
        Ok(())
    }

    pub fn optimize_chord_voicings(&mut self) {
        chord_voicing::assign_curated_voicings(&mut self.lines);
    }

    pub fn edit_chord(&mut self, line_index: usize, edit: ChordEdit) -> Result<(), &'static str> {
        let palette = self.custom_palette();
        let key = crate::chord_transpose::normalized_key(&self.selected_key)
            .or_else(|| crate::chord_transpose::normalized_key(&self.original_key))
            .unwrap_or_else(|| "C".into());
        let default_shape = |name: &str| {
            palette.iter()
                .find(|item| item.key == key && item.frets.is_some() && item.name.eq_ignore_ascii_case(name))
                .map(CustomPaletteChord::voicing_id)
                .unwrap_or_else(|| Symbol::read(name).map_or("", chord_voicing::default_shape).into())
        };
        let line = self.lines.get_mut(line_index).ok_or("歌词行不存在。")?;
        if line
            .other
            .get("IsReferenceLine")
            .and_then(|value| value.as_bool())
            == Some(true)
        {
            return Err("请在原段落编辑和弦。");
        }
        match edit {
            ChordEdit::ClearAll => {
                for line in &mut self.lines {
                    line.chords.clear();
                }
            }
            ChordEdit::PasteLine {
                source_text,
                chords,
                whole_part,
            } => {
                if chords.is_empty() {
                    return Err("请先复制本句和弦。");
                }
                let (start, end) = if whole_part {
                    let starts_at = |index| crate::lyric_edit::part_starts_at(&self.lines, index);
                    let start = (0..=line_index)
                        .rev()
                        .find(|&index| starts_at(index))
                        .unwrap_or(0);
                    let end = (line_index + 1..self.lines.len())
                        .find(|&index| starts_at(index))
                        .unwrap_or(self.lines.len());
                    (start, end)
                } else {
                    (line_index, line_index + 1)
                };
                for line in &mut self.lines[start..end] {
                    line.chords = chord_placements_for_text(&source_text, &chords, &line.text);
                }
            }
            ChordEdit::Set {
                name,
                position,
                before_char,
            } => {
                if !line.is_chord_position(position) {
                    return Err("和弦字位无效。");
                }
                let name = chord_name(&name)?;
                let shape_id = default_shape(&name);
                if let Some(chord) = line
                    .chords
                    .iter_mut()
                    .find(|chord| chord.position == position && chord.before_char == before_char)
                {
                    if !chord.name.eq_ignore_ascii_case(&name) || chord.shape_id.is_empty() {
                        chord.shape_id = shape_id;
                    }
                    chord.name = name;
                } else {
                    line.chords.push(ChordPlacement {
                        name,
                        position,
                        before_char,
                        shape_id,
                        ..ChordPlacement::default()
                    });
                    line.chords
                        .sort_by_key(|chord| (chord.position, !chord.before_char));
                }
            }
            ChordEdit::Remove { chord_index } => {
                if chord_index >= line.chords.len() {
                    return Err("和弦不存在。");
                }
                line.chords.remove(chord_index);
            }
            ChordEdit::ReplaceAll { chord_index, name } => {
                let source = chord_name(&line.chords.get(chord_index).ok_or("和弦不存在。")?.name)?;
                let name = chord_name(&name)?;
                if source.eq_ignore_ascii_case(&name) {
                    return Ok(());
                }
                let shape_id = default_shape(&name);
                for chord in self.lines.iter_mut().flat_map(|line| &mut line.chords) {
                    if chord_name(&chord.name).is_ok_and(|value| value.eq_ignore_ascii_case(&source)) {
                        chord.name.clone_from(&name);
                        chord.shape_id.clone_from(&shape_id);
                    }
                }
            }
            ChordEdit::SetLocalFingering {
                chord_index,
                expected_name,
                expected_position,
                expected_before_char,
                expected_shape_id,
                frets,
                fingers,
            } => {
                let chord = line.chords.get_mut(chord_index).ok_or("和弦不存在。")?;
                if chord.name != expected_name || chord.position != expected_position
                    || chord.before_char != expected_before_char || chord.shape_id != expected_shape_id
                {
                    return Err("和弦已经改变，请重新打开指法图。");
                }
                if frets.iter().flatten().any(|&fret| fret > 24) {
                    return Err("手画指法的品位须在 0–24。");
                }
                chord.shape_id = chord_voicing::pinned_fingering_id(frets, fingers)?;
            }
            ChordEdit::SetVoicing {
                chord_index,
                shape_id,
                all,
            } => {
                let chord = line.chords.get_mut(chord_index).ok_or("和弦不存在。")?;
                // The already-pinned local shape is a valid no-op when selected again.
                if !all && shape_id.starts_with("pinned:") && chord.shape_id == shape_id {
                    return Ok(());
                }
                let name = chord.name.clone();
                let custom = palette.iter().any(|item| {
                    item.frets.is_some()
                        && item.name.eq_ignore_ascii_case(&name)
                        && item.voicing_id() == shape_id
                });
                if !custom
                    && !chord_voicing::score_chord_voicings(&name)
                        .iter()
                        .any(|choice| choice.id == shape_id)
                {
                    return Err("该把位不适用于当前和弦。");
                }
                chord.shape_id.clone_from(&shape_id);
                if all {
                    let source = chord_name(&name)?;
                    for chord in self.lines.iter_mut().flat_map(|line| &mut line.chords) {
                        if chord_name(&chord.name).is_ok_and(|value| value.eq_ignore_ascii_case(&source)) {
                            chord.shape_id.clone_from(&shape_id);
                        }
                    }
                }
            }
        }
        Ok(())
    }
}
