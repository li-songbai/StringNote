use crate::{LyricLine, Score};
use serde::Deserialize;
use std::collections::BTreeSet;

mod anchor;
mod lines;
mod parts;

pub use anchor::align_alternate_lyric;
pub(super) use parts::part_starts_at;
use parts::{is_part_start, is_reference, make_part, nonempty_title, part_title};

#[derive(Deserialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum LyricStructureEdit {
    Batch { edits: Vec<LyricStructureEdit> },
    AutoSegment,
    InsertPart {
        index: usize,
        source: PartSource,
    },
    Insert {
        index: usize,
    },
    Remove {
        index: usize,
    },
    SetPartTitle {
        index: usize,
        title: String,
    },
    SetPartRepeat {
        index: usize,
        count: u8,
    },
    StackParts {
        target: usize,
        source: usize,
    },
    StackSelectedParts {
        starts: Vec<usize>,
    },
    ExpandStacked {
        start: Option<usize>,
    },
    CopyPartChords {
        starts: Vec<usize>,
    },
    FoldDuplicatePart {
        source: usize,
        duplicate: usize,
    },
    SwapParts {
        left_start: usize,
    },
    Split {
        index: usize,
        text: String,
        position: usize,
    },
    MergeAdjacent {
        index: usize,
    },
    ReplaceTexts {
        texts: Vec<String>,
    },
    UpdateStackedRows {
        rows: Vec<StackedRowEdit>,
    },
    ReplaceAllLyrics {
        text: String,
    },
    CompactLayout {
        rows: Vec<CompactRow>,
        joins: Vec<PhraseJoin>,
    },
    CompactSpaces,
}

#[derive(Deserialize)]
pub struct CompactRow {
    text: String,
    alternate: Vec<String>,
}

#[derive(Deserialize)]
pub struct StackedRowEdit {
    index: usize,
    text: String,
    alternate: Vec<String>,
}

#[derive(Deserialize)]
pub struct PhraseJoin {
    index: usize,
    separator: String,
}

#[derive(Deserialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum PartSource {
    New {
        title: String,
        lyrics: String,
    },
    Copy {
        start: usize,
        title: String,
        include_chords: bool,
    },
    Reference {
        start: usize,
    },
}

impl Score {
    pub fn edit_lyric_structure(&mut self, edit: LyricStructureEdit) -> Result<(), &'static str> {
        let old_len = self.lines.len();
        match edit {
            LyricStructureEdit::Batch { edits } => {
                let mut draft = self.clone();
                for edit in edits {
                    if matches!(edit, LyricStructureEdit::Batch { .. }) {
                        return Err("不能嵌套段落编排操作。");
                    }
                    draft.edit_lyric_structure(edit)?;
                }
                *self = draft;
            }
            LyricStructureEdit::AutoSegment => self.auto_segment(),
            LyricStructureEdit::StackParts { target, source } => {
                self.stack_parts(target, source)?
            }
            LyricStructureEdit::StackSelectedParts { starts } => self.stack_selected_parts(starts)?,
            LyricStructureEdit::ExpandStacked { start } => self.expand_stacked(start)?,
            LyricStructureEdit::CopyPartChords { starts } => self.copy_part_chords(starts)?,
            LyricStructureEdit::FoldDuplicatePart { source, duplicate } => {
                self.fold_duplicate_part(source, duplicate)?
            }
            LyricStructureEdit::ReplaceAllLyrics { text } => self.replace_all_lyrics(&text)?,
            LyricStructureEdit::UpdateStackedRows { rows } => {
                let mut seen = BTreeSet::new();
                let mut updated = Vec::with_capacity(rows.len());
                for row in rows {
                    if !seen.insert(row.index) {
                        return Err("同一句歌词不能重复提交。");
                    }
                    let mut line = self.lines.get(row.index).ok_or("歌词行不存在。")?.clone();
                    if row.alternate.iter().any(|verse| verse.contains(['\n', '\r'])) {
                        return Err("请每遍输入一行歌词。");
                    }
                    line.edit_stacked_text(&row.text, &row.alternate.join("\n"))?;
                    updated.push((row.index, line));
                }
                for (index, line) in updated {
                    self.lines[index] = line;
                }
            }
            LyricStructureEdit::CompactLayout { rows, joins } => {
                if rows.len() != old_len {
                    return Err("排版预览已过期。");
                }
                let mut updated = Vec::with_capacity(old_len);
                for (line, row) in self.lines.iter().zip(rows) {
                    let mut next = line.clone();
                    if !is_reference(&next) {
                        if row.alternate.iter().any(|verse| verse.contains(['\n', '\r'])) {
                            return Err("请每遍输入一行歌词。");
                        }
                        if row.text.trim().is_empty() && row.alternate.iter().any(|verse| !verse.trim().is_empty()) {
                            return Err("请先输入第一遍歌词，再填写多遍叠行。");
                        }
                        next.edit_text(&row.text);
                        next.alt_lyrics = row.alternate;
                    }
                    updated.push(next);
                }
                let mut draft = self.clone();
                draft.lines = updated;
                for PhraseJoin { index, separator } in joins {
                    draft.join_lyric_lines(index, &separator)?;
                }
                *self = draft;
            }
            LyricStructureEdit::MergeAdjacent { index } => self.merge_adjacent_lyrics(index)?,
            LyricStructureEdit::InsertPart { index, source } => {
                if index > old_len {
                    return Err("插入位置无效。");
                }
                let reference = match &source {
                    PartSource::Reference { start } => Some(*start),
                    _ => None,
                };
                let new_part = make_part(&self.lines, source)?;
                if let Some(start) = reference
                    && !is_part_start(&self.lines[start])
                {
                    let number = (0..=start)
                        .filter(|&at| part_starts_at(&self.lines, at))
                        .count();
                    self.lines[start]
                        .other
                        .insert("PartTitle".into(), format!("段落 {number}").into());
                }
                let count = new_part.len();
                if index > 0 && index < old_len && !part_starts_at(&self.lines, index) {
                    let start = (0..index)
                        .rev()
                        .find(|&at| part_starts_at(&self.lines, at))
                        .unwrap_or(0);
                    let title = format!("{}（续）", part_title(&self.lines[start], "段落"));
                    self.lines[index]
                        .other
                        .insert("PartTitle".into(), title.into());
                }
                self.lines.splice(index..index, new_part);
                for section in &mut self.tab_sections {
                    section.remap_interlude(old_len, old_len + count, |anchor| {
                        anchor + usize::from(anchor >= index) * count
                    });
                }
            }
            LyricStructureEdit::ReplaceTexts { texts } => {
                if texts.len() != old_len {
                    return Err("批量改词需要保持原来的行数。");
                }
                for (line, text) in self.lines.iter_mut().zip(texts) {
                    if !is_reference(line) {
                        line.edit_text(&text);
                    }
                }
            }
            LyricStructureEdit::CompactSpaces => {
                for line in &mut self.lines {
                    if !is_reference(line) {
                        line.edit_text(&line.text.split_whitespace().collect::<Vec<_>>().join(" "));
                    }
                }
            }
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
                if !is_reference(&self.lines[index]) {
                    let removed_title = part_title(&self.lines[index], "");
                    let will_inherit = self.lines.get(index + 1).is_some_and(|next| {
                        !is_reference(next) && !next.other.get("PartTitle").is_some_and(nonempty_title)
                    });
                    if !removed_title.is_empty() && !will_inherit {
                        let expected_ref = format!("→ 反复 [{removed_title}]");
                        let has_other_source = self.lines.iter().enumerate().any(|(at, row)| {
                            at != index && !is_reference(row) && part_title(row, "") == removed_title
                        });
                        if !has_other_source
                            && self.lines.iter().any(|row| is_reference(row) && row.text == expected_ref)
                        {
                            return Err("该段仍有反复引用，请先删除或调整引用行。");
                        }
                    }
                }
                let keep_boundary = index > 0
                    && is_reference(&self.lines[index])
                    && !is_reference(&self.lines[index - 1])
                    && self.lines.get(index + 1).is_some_and(|line| !is_reference(line) && !is_part_start(line));
                let boundary_title = keep_boundary.then(|| {
                    let number = (0..=index + 1).filter(|&at| part_starts_at(&self.lines, at)).count();
                    format!("段落 {number}").into()
                });
                let mut removed = self.lines.remove(index);
                let title = if is_reference(&removed) {
                    boundary_title
                } else {
                    removed.other.remove("PartTitle").filter(nonempty_title)
                };
                if let (Some(next), Some(title)) = (self.lines.get_mut(index), title)
                    && !is_reference(next)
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
            LyricStructureEdit::Split {
                index,
                text,
                position,
            } => {
                let line = self.lines.get_mut(index).ok_or("歌词行不存在。")?;
                let next = line.split_text(&text, position)?;
                self.lines.insert(index + 1, next);
                for section in &mut self.tab_sections {
                    section.remap_interlude(old_len, old_len + 1, |anchor| {
                        anchor + usize::from(anchor >= index)
                    });
                }
            }
            LyricStructureEdit::SetPartTitle { index, title } => {
                let line = self.lines.get(index).ok_or("歌词行不存在。")?;
                if is_reference(line) {
                    return Err("请在原段落修改标题。");
                }
                let title = title.trim();
                if title.chars().any(char::is_control) {
                    return Err("段落标题必须为单行文字。");
                }
                let old_title = part_title(line, "");
                let old_reference = if !old_title.is_empty() && title != old_title
                    && !self.lines.iter().enumerate().any(|(at, row)| {
                        at != index && !is_reference(row) && part_title(row, "") == old_title
                    }) {
                    Some(format!("→ 反复 [{old_title}]"))
                } else {
                    None
                };
                if let Some(old_reference) = old_reference
                    && self.lines.iter().any(|row| is_reference(row) && row.text == old_reference)
                {
                    if title.is_empty() || self.lines.iter().enumerate().any(|(at, row)| {
                        at != index && !is_reference(row) && part_title(row, "") == title
                    }) {
                        return Err("该段已有反复引用，请保留独立且唯一的段落名称。");
                    }
                    for row in &mut self.lines {
                        if is_reference(row) && row.text == old_reference {
                            row.text = format!("→ 反复 [{title}]");
                        }
                    }
                }
                let line = &mut self.lines[index];
                if title.is_empty() {
                    line.other.remove("PartTitle");
                    line.other.remove("RepeatCount");
                } else {
                    line.other.insert("PartTitle".into(), title.into());
                }
            }
            LyricStructureEdit::SetPartRepeat { index, count } => {
                if !(1..=4).contains(&count)
                    || index >= old_len
                    || !part_starts_at(&self.lines, index)
                    || is_reference(&self.lines[index])
                {
                    return Err("请选择有效的歌词段落和 1–4 次反复。");
                }
                self.lines[index]
                    .other
                    .insert("RepeatCount".into(), count.into());
            }
            LyricStructureEdit::SwapParts { left_start } => {
                if left_start >= old_len || !part_starts_at(&self.lines, left_start) {
                    return Err("段落起点无效。");
                }
                let middle = (left_start + 1..old_len)
                    .find(|&index| part_starts_at(&self.lines, index))
                    .ok_or("下方没有可交换的段落。")?;
                let end = (middle + 1..old_len)
                    .find(|&index| part_starts_at(&self.lines, index))
                    .unwrap_or(old_len);
                for index in [left_start, middle] {
                    if !is_reference(&self.lines[index]) && !is_part_start(&self.lines[index]) {
                        let number = (0..=index)
                            .filter(|&at| part_starts_at(&self.lines, at))
                            .count();
                        self.lines[index]
                            .other
                            .insert("PartTitle".into(), format!("段落 {number}").into());
                    }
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
