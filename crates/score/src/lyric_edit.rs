use crate::{LyricLine, Score};
use serde::Deserialize;
use serde_json::Value;

#[derive(Deserialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum LyricStructureEdit {
    Insert { index: usize },
    Remove { index: usize },
    SetPartTitle { index: usize, title: String },
    SwapParts { left_start: usize },
}

impl Score {
    pub fn edit_lyric_structure(&mut self, edit: LyricStructureEdit) -> Result<(), &'static str> {
        let old_len = self.lines.len();
        match edit {
            LyricStructureEdit::Insert { index } => {
                if index > old_len {
                    return Err("插入位置无效。");
                }
                self.lines.insert(index, LyricLine::default());
                for section in &mut self.tab_sections {
                    section.remap_interlude(old_len, old_len + 1, |anchor| {
                        anchor + usize::from(anchor >= index)
                    });
                }
            }
            LyricStructureEdit::Remove { index } => {
                if index >= old_len {
                    return Err("歌词行不存在。");
                }
                let mut removed = self.lines.remove(index);
                let title = removed.other.remove("PartTitle").filter(nonempty_title);
                if let (Some(next), Some(title)) = (self.lines.get_mut(index), title)
                    && !next.other.get("PartTitle").is_some_and(nonempty_title)
                {
                    next.other.insert("PartTitle".into(), title);
                    let repeat = removed.other.remove("RepeatCount").unwrap_or(1.into());
                    next.other.insert("RepeatCount".into(), repeat);
                }
                for section in &mut self.tab_sections {
                    section.remap_interlude(old_len, old_len - 1, |anchor| {
                        if anchor >= index {
                            anchor.saturating_sub(1)
                        } else {
                            anchor
                        }
                    });
                }
            }
            LyricStructureEdit::SetPartTitle { index, title } => {
                let line = self.lines.get_mut(index).ok_or("歌词行不存在。")?;
                let title = title.trim();
                if title.chars().any(char::is_control) {
                    return Err("段落标题必须为单行文字。");
                }
                if title.is_empty() {
                    line.other.remove("PartTitle");
                    line.other.remove("RepeatCount");
                } else {
                    line.other.insert("PartTitle".into(), title.into());
                }
            }
            LyricStructureEdit::SwapParts { left_start } => {
                if left_start >= old_len
                    || (left_start != 0 && !is_part_start(&self.lines[left_start]))
                {
                    return Err("段落起点无效。");
                }
                let middle = left_start
                    + 1
                    + self.lines[left_start + 1..]
                        .iter()
                        .position(is_part_start)
                        .ok_or("下方没有可交换的段落。")?;
                let end = self.lines[middle + 1..]
                    .iter()
                    .position(is_part_start)
                    .map_or(old_len, |next| middle + 1 + next);
                if left_start == 0 && !is_part_start(&self.lines[0]) {
                    self.lines[0]
                        .other
                        .insert("PartTitle".into(), "段落 1".into());
                }
                let left_len = middle - left_start;
                let right_len = end - middle;
                self.lines[left_start..end].rotate_left(left_len);
                for section in &mut self.tab_sections {
                    section.remap_interlude(old_len, old_len, |anchor| {
                        if (left_start..middle).contains(&anchor) {
                            anchor + right_len
                        } else if (middle..end).contains(&anchor) {
                            anchor - left_len
                        } else {
                            anchor
                        }
                    });
                }
            }
        }
        Ok(())
    }
}

fn nonempty_title(value: &Value) -> bool {
    value.as_str().is_some_and(|title| !title.trim().is_empty())
}

fn is_part_start(line: &LyricLine) -> bool {
    line.other.get("PartTitle").is_some_and(nonempty_title)
}

impl LyricLine {
    pub fn edit_stacked_text(
        &mut self,
        primary: &str,
        alternate: &str,
    ) -> Result<(), &'static str> {
        if self.other.get("IsReferenceLine").and_then(Value::as_bool) == Some(true) {
            return Err("请在原段落编辑歌词。");
        }
        let mut rows = alternate
            .replace("\r\n", "\n")
            .replace('\r', "\n")
            .split('\n')
            .map(str::to_owned)
            .collect::<Vec<_>>();
        while rows.last().is_some_and(|row| row.trim().is_empty()) {
            rows.pop();
        }
        if !rows.is_empty() && primary.trim().is_empty() {
            return Err("叠行歌词需要填写主歌词。");
        }
        self.edit_text(primary);
        self.alt_lyrics = rows;
        Ok(())
    }

    /// Remap existing chord anchors using the legacy editor's UTF-16 matching rules.
    pub fn edit_text(&mut self, text: &str) {
        let text = text.replace("\r\n", " ").replace(['\r', '\n'], " ");
        let text = text.trim_end();
        if self.text == text {
            return;
        }
        if !self.chords.is_empty() {
            let old: Vec<_> = self.text.encode_utf16().collect();
            let new: Vec<_> = text.encode_utf16().collect();
            let anchors = matched_pairs(&old, &new);
            for chord in &mut self.chords {
                let position = (chord.position.max(0) as usize).min(old.len());
                chord.position = if old.is_empty() {
                    (chord.position.max(0) as usize).min(new.len())
                } else {
                    map_position(position, chord.before_char, old.len(), new.len(), &anchors)
                } as i32;
            }
            if !old.is_empty() && !new.is_empty() {
                self.chords
                    .sort_by_key(|chord| (chord.position, !chord.before_char));
            }
            self.chords
                .dedup_by_key(|chord| (chord.position, chord.before_char));
        }
        self.text = text.to_owned();
    }
}

fn matched_pairs(old: &[u16], new: &[u16]) -> Vec<(usize, usize)> {
    let prefix = old.iter().zip(new).take_while(|(a, b)| a == b).count();
    let suffix = old[prefix..]
        .iter()
        .rev()
        .zip(new[prefix..].iter().rev())
        .take_while(|(a, b)| a == b)
        .count();
    let mut pairs: Vec<_> = (0..prefix).map(|index| (index, index)).collect();
    let old_middle = &old[prefix..old.len() - suffix];
    let new_middle = &new[prefix..new.len() - suffix];
    if !old_middle.is_empty()
        && !new_middle.is_empty()
        && old_middle.len().saturating_mul(new_middle.len()) <= 65_536
    {
        let columns = new_middle.len() + 1;
        let mut lengths = vec![0u32; (old_middle.len() + 1) * columns];
        for (i, a) in old_middle.iter().enumerate().rev() {
            for (j, b) in new_middle.iter().enumerate().rev() {
                let cell = i * columns + j;
                lengths[cell] = if a == b {
                    lengths[cell + columns + 1] + 1
                } else {
                    lengths[cell + columns].max(lengths[cell + 1])
                };
            }
        }
        let (mut i, mut j) = (0, 0);
        while i < old_middle.len() && j < new_middle.len() {
            if old_middle[i] == new_middle[j] {
                pairs.push((prefix + i, prefix + j));
                i += 1;
                j += 1;
            } else if lengths[(i + 1) * columns + j] >= lengths[i * columns + j + 1] {
                i += 1;
            } else {
                j += 1;
            }
        }
    }
    pairs.extend((old.len() - suffix..old.len()).zip(new.len() - suffix..new.len()));
    pairs
}

fn map_position(
    position: usize,
    before_char: bool,
    old_len: usize,
    new_len: usize,
    anchors: &[(usize, usize)],
) -> usize {
    if position == old_len {
        return new_len;
    }
    let next = anchors.partition_point(|&(old, _)| old < position);
    let (old_end, new_end) = anchors.get(next).copied().unwrap_or((old_len, new_len));
    if position == old_end {
        return if before_char && position == 0 {
            0
        } else {
            new_end
        };
    }
    let (old_start, new_start) = if next == 0 {
        (0, 0)
    } else {
        let (old, new) = anchors[next - 1];
        (old + 1, new + 1)
    };
    let old_gap = old_end - old_start;
    let new_gap = new_end - new_start;
    if old_gap <= 1 || new_gap <= 1 {
        return new_start;
    }
    let fraction = (position - old_start) as f64 / (old_gap - 1) as f64;
    new_start + (fraction * (new_gap - 1) as f64).round() as usize
}
