use crate::{ChordPlacement, Score, chord_transpose::Symbol, chord_voicing};
use serde::Deserialize;

#[derive(Deserialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum ChordEdit {
    Set {
        name: String,
        position: i32,
        before_char: bool,
    },
    Remove {
        chord_index: usize,
    },
}

impl Score {
    pub fn edit_chord(&mut self, line_index: usize, edit: ChordEdit) -> Result<(), &'static str> {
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
            ChordEdit::Set {
                name,
                position,
                before_char,
            } => {
                if !line.is_chord_position(position) {
                    return Err("和弦字位无效。");
                }
                let name = name.trim().replace('♯', "#").replace('♭', "b");
                if name.is_empty()
                    || name.chars().count() > 32
                    || name.chars().any(char::is_control)
                {
                    return Err("请输入 32 字以内的和弦名称。");
                }
                // Preserve custom labels and only assign a bundled fingering when there is a match.
                let shape_id = Symbol::read(&name).map_or("", chord_voicing::default_shape);
                if let Some(chord) = line
                    .chords
                    .iter_mut()
                    .find(|chord| chord.position == position && chord.before_char == before_char)
                {
                    if !chord.name.eq_ignore_ascii_case(&name) || chord.shape_id.is_empty() {
                        chord.shape_id = shape_id.into();
                    }
                    chord.name = name;
                } else {
                    line.chords.push(ChordPlacement {
                        name,
                        position,
                        before_char,
                        shape_id: shape_id.into(),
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
        }
        Ok(())
    }
}
