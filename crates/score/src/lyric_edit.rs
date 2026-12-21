use crate::{LyricLine, Score};
use serde::Deserialize;
use serde_json::Value;
use std::collections::BTreeSet;
use std::collections::{HashMap, VecDeque};
use unicode_segmentation::UnicodeSegmentation;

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

    fn merge_adjacent_lyrics(&mut self, index: usize) -> Result<(), &'static str> {
        let next = index.checked_add(1).ok_or("合句位置无效。")?;
        let right = self.lines.get(next).ok_or("合句位置无效。")?;
        let left = &self.lines[index];
        if is_reference(left) || is_reference(right)
            || self.tab_sections.iter().any(|tab| tab.is_interlude_at(index))
        {
            return Err("反复引用或已有间奏两侧不能合句。");
        }

        let mut right = self.lines.remove(next);
        let left = &mut self.lines[index];
        let left_text = left.text.trim_end();
        let right_text = right.text.trim_start();
        let left_end = left_text.encode_utf16().count() as i32;
        let right_start = (right.text.encode_utf16().count() - right_text.encode_utf16().count()) as i32;
        let right_end = right_text.encode_utf16().count() as i32;
        left.chords.sort_by_key(|chord| (chord.position, !chord.before_char));
        right.chords.sort_by_key(|chord| (chord.position, !chord.before_char));
        let (mut body, mut seam): (Vec<_>, Vec<_>) = std::mem::take(&mut left.chords)
            .into_iter().partition(|chord| chord.position < left_end);
        let left_has_tail = !seam.is_empty();
        let (leading, mut following): (Vec<_>, Vec<_>) = std::mem::take(&mut right.chords).into_iter()
            .partition(|chord| right_text.is_empty() || chord.position < right_start);
        seam.extend(leading);
        let head_chord = following.first().filter(|chord| chord.position == right_start);
        let pickup = following.iter().any(|chord| chord.position == right_start && chord.before_char);
        let pause = left_text.ends_with(['，', '。', '、', '！', '？', '；', '：', '…', '—']);
        let spaces = if right_text.is_empty() {
            if seam.len() > 1 { seam.len() * 2 - 1 } else { 0 }
        } else if !seam.is_empty() {
            seam.len() * 2 + usize::from(head_chord.is_some())
        } else if left_text.is_empty() {
            0
        } else if pickup {
            if pause { 2 } else { 3 }
        } else {
            usize::from(!pause)
        };
        let separator = " ".repeat(spaces);
        let single_tail = right_text.is_empty() && seam.len() == 1 && left_has_tail;
        for (slot, chord) in seam.iter_mut().enumerate() {
            chord.position = left_end + (slot * 2) as i32;
            chord.before_char &= single_tail;
        }
        for chord in &mut following {
            chord.position = left_end + spaces as i32 + (chord.position - right_start).clamp(0, right_end);
        }
        body.extend(seam);
        body.extend(following);
        body.sort_by_key(|chord| (chord.position, !chord.before_char));
        body.dedup_by_key(|chord| (chord.position, chord.before_char));
        let left_cells: usize = left_text.graphemes(true).map(half_cells).sum();
        left.alt_lyrics.resize(left.alt_lyrics.len().max(right.alt_lyrics.len()), String::new());
        for (index, verse) in left.alt_lyrics.iter_mut().enumerate() {
            let first = verse.trim_end();
            let second = right.alt_lyrics.get(index).map_or("", |text| text.trim_start());
            let cells: usize = first.graphemes(true).map(half_cells).sum();
            *verse = if second.is_empty() { first.to_owned() } else {
                format!("{first}{}{separator}{second}", " ".repeat(left_cells.saturating_sub(cells)))
            };
        }
        left.text = format!("{left_text}{separator}{right_text}");
        left.chords = body;
        if !is_part_start(left) && is_part_start(&right) {
            for key in ["PartTitle", "RepeatCount"] {
                if let Some(value) = right.other.remove(key) {
                    left.other.insert(key.into(), value);
                }
            }
        }
        self.remap_after_lyric_join(index);
        Ok(())
    }

    fn join_lyric_lines(&mut self, index: usize, separator: &str) -> Result<(), &'static str> {
        let right_index = index.checked_add(1).ok_or("合句位置无效。")?;
        let right = self.lines.get(right_index).ok_or("合句位置无效。")?;
        let left = &self.lines[index];
        if is_reference(left)
            || part_starts_at(&self.lines, right_index)
            || left.alt_lyrics.len() != right.alt_lyrics.len()
            || !matches!(separator, "" | " " | "  ")
            || self
                .tab_sections
                .iter()
                .any(|tab| tab.is_interlude_at(index))
        {
            return Err("不能跨段落或已有间奏合句。");
        }
        let mut right = self.lines.remove(right_index);
        let left = &mut self.lines[index];
        let offset = (left.text.encode_utf16().count() + separator.len()) as i32;
        left.text.push_str(separator);
        left.text.push_str(&right.text);
        for (left, right) in left.alt_lyrics.iter_mut().zip(right.alt_lyrics) {
            left.push_str(separator);
            left.push_str(&right);
        }
        for chord in &mut right.chords {
            chord.position += offset;
        }
        left.chords.extend(right.chords);
        left.chords
            .sort_by_key(|chord| (chord.position, !chord.before_char));
        left.chords
            .dedup_by_key(|chord| (chord.position, chord.before_char));
        self.remap_after_lyric_join(index);
        Ok(())
    }

    fn remap_after_lyric_join(&mut self, index: usize) {
        let len = self.lines.len();
        for section in &mut self.tab_sections {
            section.remap_interlude(len + 1, len, |anchor| {
                anchor - usize::from(anchor > index)
            });
        }
    }

    fn replace_all_lyrics(&mut self, text: &str) -> Result<(), &'static str> {
        let incoming = Self::import_lyrics(text.as_bytes(), &self.title)
            .map_err(|_| "无法读取全文歌词。")?
            .lines;
        if incoming.is_empty() {
            return Err("请至少保留一句歌词。");
        }
        let has_titles = incoming.iter().any(is_part_start);
        let old_len = self.lines.len();
        let same_length = old_len == incoming.len();
        let mut matched = vec![None; incoming.len()];
        let mut used = vec![false; old_len];
        for (index, line) in incoming.iter().enumerate() {
            if self
                .lines
                .get(index)
                .is_some_and(|old| old.text == line.text)
            {
                matched[index] = Some(index);
                used[index] = true;
            }
        }
        let mut exact: HashMap<&str, VecDeque<usize>> = HashMap::new();
        for (index, line) in self.lines.iter().enumerate() {
            if !used[index] {
                exact.entry(&line.text).or_default().push_back(index);
            }
        }
        for (position, line) in incoming.iter().enumerate() {
            if matched[position].is_none()
                && let Some(index) = exact
                    .get_mut(line.text.as_str())
                    .and_then(VecDeque::pop_front)
            {
                matched[position] = Some(index);
                used[index] = true;
            }
        }
        let mut remapped = vec![None; old_len];
        let mut lines = Vec::with_capacity(incoming.len());
        for (index, line) in incoming.into_iter().enumerate() {
            let source = matched[index].or_else(|| {
                (same_length && !used[index] && !is_reference(&self.lines[index])).then_some(index)
            });
            if let Some(source) = source {
                let mut old = self.lines[source].clone();
                old.edit_text(&line.text);
                if has_titles {
                    old.other.remove("PartTitle");
                    if let Some(title) = line.other.get("PartTitle") {
                        old.other.insert("PartTitle".into(), title.clone());
                    }
                }
                remapped[source] = Some(index);
                lines.push(old);
            } else {
                lines.push(line);
            }
        }
        let new_len = lines.len();
        for section in &mut self.tab_sections {
            section.remap_interlude(old_len, new_len, |anchor| {
                remapped[anchor]
                    .or_else(|| remapped[..anchor].iter().rev().flatten().copied().next())
                    .unwrap_or(anchor.min(new_len - 1))
            });
        }
        self.lines = lines;
        Ok(())
    }

    fn fold_duplicate_part(&mut self, source: usize, duplicate: usize) -> Result<(), &'static str> {
        let length = self.lines.len();
        if source >= duplicate
            || duplicate >= length
            || [source, duplicate].into_iter().any(|at| {
                !part_starts_at(&self.lines, at) || is_reference(&self.lines[at])
            })
        {
            return Err("请选择前面的原段和后面的重复段。");
        }
        let end = |start| {
            (start + 1..length)
                .find(|&at| part_starts_at(&self.lines, at))
                .unwrap_or(length)
        };
        let duplicate_end = end(duplicate);
        let original = &self.lines[source..end(source)];
        let repeated = &self.lines[duplicate..duplicate_end];
        if original.len() != repeated.len()
            || !original.iter().any(|line| !line.text.trim().is_empty())
            || original.iter().zip(repeated).any(|(a, b)| {
                a.text != b.text
                    || a.alt_lyrics != b.alt_lyrics
                    || a.chords != b.chords
                    || a.other.iter().any(|(key, value)| {
                        key != "PartTitle" && b.other.get(key) != Some(value)
                    })
                    || b.other.keys().any(|key| key != "PartTitle" && !a.other.contains_key(key))
            })
        {
            return Err("两段的歌词、叠行、和弦或演奏设置不同，无法折成反复引用。");
        }
        if self.tab_sections.iter().any(|tab| {
            (source..end(source)).chain(duplicate..duplicate_end).any(|line| tab.is_interlude_at(line))
        }) {
            return Err("原段或重复段含六线谱间奏，无法直接折叠。");
        }
        let source_title = part_title(&self.lines[source], "");
        let duplicate_title = part_title(&self.lines[duplicate], "");
        if !duplicate_title.is_empty() && duplicate_title != source_title && self.lines.iter().any(|line| {
            is_reference(line) && line.text == format!("→ 反复 [{duplicate_title}]")
        }) {
            return Err("重复段已有反复引用，请先调整引用。");
        }
        let reference = make_part(&self.lines, PartSource::Reference { start: source })?;
        if source_title.is_empty() {
            let number = (0..=source).filter(|&at| part_starts_at(&self.lines, at)).count();
            self.lines[source].other.insert("PartTitle".into(), format!("段落 {number}").into());
        }
        self.lines.splice(duplicate..duplicate_end, reference);
        let removed = duplicate_end - duplicate - 1;
        for tab in &mut self.tab_sections {
            tab.remap_interlude(length, length - removed, |anchor| {
                anchor - if anchor >= duplicate_end { removed } else { 0 }
            });
        }
        Ok(())
    }

    fn copy_part_chords(&mut self, starts: Vec<usize>) -> Result<(), &'static str> {
        let selected: BTreeSet<_> = starts.into_iter().collect();
        let length = self.lines.len();
        if selected.len() < 2 || selected.iter().any(|&start| {
            start >= length || !part_starts_at(&self.lines, start) || is_reference(&self.lines[start])
        }) {
            return Err("请选择至少两个可编辑的歌词段落。");
        }
        let ranges: Vec<_> = selected.into_iter().map(|start| {
            let end = (start + 1..length)
                .find(|&index| part_starts_at(&self.lines, index))
                .unwrap_or(length);
            start..end
        }).collect();
        let source = ranges.iter().find(|range| {
            self.lines[(*range).clone()].iter().any(|line| !line.chords.is_empty())
        }).ok_or("勾选的段落中没有可复制的和弦。")?;
        let source_lines = self.lines[source.clone()].to_vec();
        for range in &ranges {
            if range == source {
                continue;
            }
            for (from, to) in source_lines.iter().zip(&mut self.lines[range.clone()]) {
                to.chords = crate::chord_edit::chord_placements_for_text(&from.text, &from.chords, &to.text);
            }
        }
        Ok(())
    }

    fn expand_stacked(&mut self, selected: Option<usize>) -> Result<(), &'static str> {
        let starts: Vec<_> = (0..self.lines.len())
            .filter(|&index| part_starts_at(&self.lines, index))
            .collect();
        if selected.is_some_and(|start| {
            !starts.contains(&start) || is_reference(&self.lines[start])
        }) {
            return Err("请选择可展开的歌词段落。");
        }
        let length = self.lines.len();
        let mut changed = false;
        // Later insertions leave the coordinates of earlier source parts intact.
        for (number, &start) in starts.iter().enumerate().rev() {
            if selected.is_some_and(|selected| selected != start) || is_reference(&self.lines[start]) {
                continue;
            }
            let end = starts.get(number + 1).copied().unwrap_or(length);
            let fallback = if starts.len() == 1 { "全曲".to_owned() } else { format!("段落 {}", number + 1) };
            let title = part_title(&self.lines[start], &fallback);
            let lines = &self.lines[start..end];
            let verses = lines.iter().map(|line| line.alt_lyrics.len()).max().unwrap_or(0);
            if verses == 0 {
                continue;
            }
            let mut expanded = Vec::new();
            for verse in 0..verses {
                let mut first = true;
                for source in lines {
                    let Some(alternate) = source.alt_lyrics.get(verse) else { continue };
                    let text = alternate.trim().split(' ').filter(|word| !word.is_empty()).collect::<Vec<_>>().join(" ");
                    if text.is_empty() {
                        continue;
                    }
                    let chords = crate::chord_edit::chord_placements_for_text(&source.text, &source.chords, &text);
                    let mut line = LyricLine { text, chords, ..LyricLine::default() };
                    if first {
                        line.other.insert("PartTitle".into(), format!("{title} · 第{}遍", verse + 2).into());
                        first = false;
                    }
                    expanded.push(line);
                }
            }
            for line in &mut self.lines[start..end] {
                line.alt_lyrics.clear();
            }
            let length_before_insert = self.lines.len();
            let added = expanded.len();
            self.lines.splice(end..end, expanded);
            for tab in &mut self.tab_sections {
                tab.remap_interlude(length_before_insert, length_before_insert + added, |anchor| {
                    anchor + usize::from(anchor >= end) * added
                });
            }
            changed = true;
        }
        if !changed {
            return Err("没有可展开的叠行歌词。");
        }
        Ok(())
    }

    fn stack_selected_parts(&mut self, starts: Vec<usize>) -> Result<(), &'static str> {
        let starts: BTreeSet<_> = starts.into_iter().collect();
        let length = self.lines.len();
        if !(2..=4).contains(&starts.len()) || starts.iter().any(|&start| {
            start >= length || !part_starts_at(&self.lines, start) || is_reference(&self.lines[start])
        }) {
            return Err("请选择 2–4 个可编辑的歌词段落。");
        }
        let mut ranges = starts.into_iter().map(|start| {
            let end = (start + 1..length)
                .find(|&index| part_starts_at(&self.lines, index))
                .unwrap_or(length);
            start..end
        });
        let target = ranges.next().unwrap();
        let sources: Vec<_> = ranges.collect();
        let mut stacked = self.lines[target.clone()].to_vec();
        let existing_verses = stacked.iter().map(|line| line.alt_lyrics.len()).max().unwrap_or(0);
        for line in &mut stacked {
            line.alt_lyrics.resize(existing_verses, String::new());
        }
        let mut extra = Vec::new();
        for range in &sources {
            self.validate_stack_source(range.clone())?;
            let lines = &self.lines[range.clone()];
            let verses = 1 + lines.iter().take(stacked.len()).map(|line| line.alt_lyrics.len()).max().unwrap_or(0);
            for (index, main) in stacked.iter_mut().enumerate() {
                let previous = main.alt_lyrics.len();
                if let Some(alternate) = lines.get(index) {
                    if !stack_chords_compatible(main, alternate) {
                        return Err("勾选段落的和弦字位不一致，请先调整和弦再合并。");
                    }
                    if main.text.trim().is_empty()
                        && (!alternate.text.trim().is_empty()
                            || alternate.alt_lyrics.iter().any(|text| !text.trim().is_empty()))
                    {
                        return Err("主段存在空句，无法将非空歌词并入叠行。");
                    }
                    main.alt_lyrics.push(align_alternate_lyric(&main.text, &alternate.text));
                    main.alt_lyrics.extend(alternate.alt_lyrics.iter()
                        .map(|text| align_alternate_lyric(&main.text, text)));
                }
                main.alt_lyrics.resize(previous + verses, String::new());
            }
            for mut line in lines.iter().skip(stacked.len()).cloned() {
                line.other.remove("PartTitle");
                line.other.remove("RepeatCount");
                extra.push(line);
            }
        }
        if !is_part_start(&stacked[0]) {
            stacked[0].other.insert("PartTitle".into(), "主歌".into());
        }
        let added = extra.len();
        let removed: usize = sources.iter().map(|range| range.len()).sum();
        self.lines[target.clone()].clone_from_slice(&stacked);
        for range in sources.iter().rev() {
            self.lines.drain(range.clone());
        }
        self.lines.splice(target.end..target.end, extra);
        for tab in &mut self.tab_sections {
            tab.remap_interlude(length, length - removed + added, |anchor| {
                let preceding: usize = sources.iter().filter(|range| range.end <= anchor)
                    .map(|range| range.len()).sum();
                anchor - preceding + usize::from(anchor >= target.end) * added
            });
        }
        Ok(())
    }

    fn validate_stack_source(&self, source: std::ops::Range<usize>) -> Result<(), &'static str> {
        let title = part_title(&self.lines[source.start], "");
        if source.into_iter().any(|line| self.tab_sections.iter().any(|tab| tab.is_interlude_at(line))) {
            return Err("来源段落含六线谱间奏，无法直接合并为叠行。");
        }
        if !title.is_empty() && self.lines.iter().any(|line| is_reference(line) && line.text == format!("→ 反复 [{title}]")) {
            return Err("来源段落仍有反复引用，请先调整引用。");
        }
        Ok(())
    }

    fn stack_parts(&mut self, target: usize, source: usize) -> Result<(), &'static str> {
        let length = self.lines.len();
        if target == source
            || [target, source].into_iter().any(|at| {
                at >= length || !part_starts_at(&self.lines, at) || is_reference(&self.lines[at])
            })
        {
            return Err("请选择两个不同的歌词段落。");
        }
        let end = |start| {
            (start + 1..length)
                .find(|&at| part_starts_at(&self.lines, at))
                .unwrap_or(length)
        };
        let target_end = end(target);
        let source_end = end(source);
        let count = source_end - source;
        if target_end - target != count {
            return Err("叠行需要两个段落的句数相同。");
        }
        self.validate_stack_source(source..source_end)?;
        for (main, alternate) in self.lines[target..target_end]
            .iter()
            .zip(&self.lines[source..source_end])
        {
            if !stack_chords_compatible(main, alternate) || main.text.trim().is_empty() {
                return Err("两段的和弦字位不一致，或主段有空句，无法直接叠行。");
            }
        }
        let alternates: Vec<_> = self.lines[source..source_end]
            .iter()
            .zip(&self.lines[target..target_end])
            .map(|(line, main)| {
                std::iter::once(&line.text)
                    .chain(&line.alt_lyrics)
                    .map(|text| align_alternate_lyric(&main.text, text))
                    .collect::<Vec<_>>()
            })
            .collect();
        for (line, alternate) in self.lines[target..target_end].iter_mut().zip(alternates) {
            line.alt_lyrics.extend(alternate);
        }
        self.lines.drain(source..source_end);
        for tab in &mut self.tab_sections {
            tab.remap_interlude(length, length - count, |anchor| {
                anchor - if anchor >= source_end { count } else { 0 }
            });
        }
        Ok(())
    }

    fn auto_segment(&mut self) {
        let length = self.lines.len();
        if !(4..=600).contains(&length) {
            return;
        }
        let normalized: Vec<String> = self
            .lines
            .iter()
            .map(|line| {
                if is_reference(line) {
                    String::new()
                } else {
                    line.text
                        .chars()
                        .filter(|ch| ch.is_alphanumeric())
                        .flat_map(char::to_lowercase)
                        .collect()
                }
            })
            .collect();
        let mut starts: BTreeSet<_> = (0..length)
            .filter(|&index| {
                part_starts_at(&self.lines, index)
                    || (index > 0
                        && normalized[index - 1].is_empty()
                        && !normalized[index].is_empty())
                    || (index > 0
                        && self
                            .tab_sections
                            .iter()
                            .any(|tab| tab.is_interlude_at(index - 1)))
            })
            .collect();
        let mut matched: Vec<_> = normalized.iter().map(String::is_empty).collect();
        let mut chorus = BTreeSet::new();
        fn available(
            starts: &BTreeSet<usize>,
            matched: &[bool],
            start: usize,
            count: usize,
        ) -> bool {
            !matched[start..start + count].iter().any(|&value| value)
                && starts.range(start + 1..start + count).next().is_none()
        }
        for count in (2..=16.min(length / 2)).rev() {
            for start in 0..=length - count {
                if !available(&starts, &matched, start, count) {
                    continue;
                }
                let mut occurrences = vec![start];
                let mut next = start + count;
                while next + count <= length {
                    if available(&starts, &matched, next, count)
                        && normalized[start..start + count] == normalized[next..next + count]
                    {
                        occurrences.push(next);
                        next += count;
                    } else {
                        next += 1;
                    }
                }
                if occurrences.len() < 2 {
                    continue;
                }
                for position in occurrences {
                    starts.insert(position);
                    if position + count < length {
                        starts.insert(position + count);
                    }
                    chorus.insert(position);
                    matched[position..position + count].fill(true);
                }
            }
        }
        let spans: Vec<_> = starts.iter().copied().chain([length]).collect();
        let widths: Vec<_> = normalized
            .iter()
            .map(|text| text.encode_utf16().count())
            .collect();
        for span in spans.windows(2) {
            let [from, to] = [span[0], span[1]];
            let span_widths = &widths[from..to];
            if span_widths.len() < 8 || span_widths.contains(&0) || chorus.contains(&from) {
                continue;
            }
            for count in [4, 6, 8, 2] {
                if span_widths.len() < count * 2 || span_widths.len() % count != 0 {
                    continue;
                }
                if span_widths.chunks_exact(count).skip(1).all(|chunk| {
                    span_widths[..count]
                        .iter()
                        .zip(chunk)
                        .map(|(a, b)| a.abs_diff(*b))
                        .sum::<usize>()
                        <= 3 * count
                }) {
                    starts.extend((from + count..to).step_by(count));
                    break;
                }
            }
        }
        let positions: Vec<_> = starts
            .into_iter()
            .filter(|&index| !normalized[index].is_empty())
            .collect();
        if positions.len() <= 1 {
            return;
        }
        for (number, index) in positions.into_iter().enumerate() {
            if !is_part_start(&self.lines[index]) {
                let title = if chorus.contains(&index) {
                    "副歌".into()
                } else {
                    format!("段落 {}", number + 1)
                };
                self.lines[index]
                    .other
                    .insert("PartTitle".into(), title.into());
            }
        }
    }
}

fn stack_chords_compatible(main: &LyricLine, alternate: &LyricLine) -> bool {
    alternate.chords.is_empty()
        || main.chords.len() == alternate.chords.len()
            && main.chords.iter().zip(&alternate.chords).all(|(a, b)| {
                a.name.eq_ignore_ascii_case(&b.name)
                    && a.position == b.position
                    && a.before_char == b.before_char
            })
}

pub(super) fn part_starts_at(lines: &[LyricLine], index: usize) -> bool {
    index == 0
        || is_part_start(&lines[index])
        || is_reference(&lines[index])
        || is_reference(&lines[index - 1])
}

fn part_title<'a>(line: &'a LyricLine, fallback: &'a str) -> &'a str {
    line.other
        .get("PartTitle")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|title| !title.is_empty())
        .unwrap_or(fallback)
}

fn make_part(lines: &[LyricLine], source: PartSource) -> Result<Vec<LyricLine>, &'static str> {
    let mut result: Vec<LyricLine>;
    let title;
    match source {
        PartSource::New {
            title: requested,
            lyrics,
        } => {
            title = requested;
            result = lyrics
                .lines()
                .map(|text| LyricLine {
                    text: text.trim_end().into(),
                    ..LyricLine::default()
                })
                .collect();
            if result.is_empty() {
                result.push(LyricLine::default());
            }
        }
        PartSource::Copy {
            start,
            title: requested,
            include_chords,
        } => {
            let first = lines
                .get(start)
                .filter(|line| !is_reference(line) && part_starts_at(lines, start))
                .ok_or("请选择原歌词段落。")?;
            title = if requested.trim().is_empty() {
                part_title(first, "复用段落").into()
            } else {
                requested
            };
            let end = (start + 1..lines.len())
                .find(|&index| part_starts_at(lines, index))
                .unwrap_or(lines.len());
            result = lines[start..end].to_vec();
            if !include_chords {
                for line in &mut result {
                    line.chords.clear();
                }
            }
        }
        PartSource::Reference { start } => {
            let first = lines
                .get(start)
                .filter(|line| !is_reference(line) && part_starts_at(lines, start))
                .ok_or("请选择原歌词段落。")?;
            let number = (0..=start).filter(|&at| part_starts_at(lines, at)).count();
            let fallback = format!("段落 {number}");
            let mut reference = LyricLine {
                text: format!("→ 反复 [{}]", part_title(first, &fallback)),
                ..LyricLine::default()
            };
            reference
                .other
                .insert("IsReferenceLine".into(), true.into());
            return Ok(vec![reference]);
        }
    }
    let title = title.trim();
    if title.is_empty() || title.chars().any(char::is_control) {
        return Err("请填写单行段落名称。");
    }
    result[0].other.insert("PartTitle".into(), title.into());
    Ok(result)
}

fn is_reference(line: &LyricLine) -> bool {
    line.other.get("IsReferenceLine").and_then(Value::as_bool) == Some(true)
}

fn nonempty_title(value: &Value) -> bool {
    value.as_str().is_some_and(|title| !title.trim().is_empty())
}

fn is_part_start(line: &LyricLine) -> bool {
    line.other.get("PartTitle").is_some_and(nonempty_title)
}

impl LyricLine {
    fn split_text(&mut self, text: &str, position: usize) -> Result<Self, &'static str> {
        if self.other.get("IsReferenceLine").and_then(Value::as_bool) == Some(true) {
            return Err("请在原段落编辑歌词。");
        }
        if text.contains(['\n', '\r']) {
            return Err("断句前请输入单行歌词。");
        }
        let text = text.trim_end();
        let cut = position.min(text.encode_utf16().count());
        let mut units = 0;
        let byte = text
            .grapheme_indices(true)
            .find_map(|(byte, grapheme)| {
                let start = units;
                units += grapheme.encode_utf16().count();
                (cut == start).then_some(byte)
            })
            .or_else(|| (cut == units).then_some(text.len()))
            .ok_or("请选择完整字符之间的断句位置。")?;
        self.edit_text(text);
        let (left, right) = text.split_at(byte);
        let left_trimmed = left.trim_end();
        let right_trimmed = right.trim_start();
        let left_length = left_trimmed.encode_utf16().count();
        let right_spaces = (right.len() - right_trimmed.len()).min(right.len());
        let right_units = right[..right_spaces].encode_utf16().count();
        // Keep spaces carrying chords so trimming cannot collapse distinct anchors.
        let keep_left = self
            .chords
            .iter()
            .any(|chord| (left_length..cut).contains(&(chord.position as usize)));
        let keep_right = self
            .chords
            .iter()
            .any(|chord| (cut..cut + right_units).contains(&(chord.position as usize)));
        let mut next = Self {
            text: if keep_right { right } else { right_trimmed }.to_owned(),
            ..Self::default()
        };
        let shift = cut + if keep_right { 0 } else { right_units };
        (self.chords, next.chords) = std::mem::take(&mut self.chords)
            .into_iter()
            .partition(|chord| chord.position < cut as i32);
        for chord in &mut next.chords {
            chord.position = (chord.position - shift as i32).max(0);
        }
        self.text = if keep_left { left } else { left_trimmed }.to_owned();
        let cells: usize = text[..byte + if keep_right { 0 } else { right_spaces }]
            .graphemes(true)
            .map(half_cells)
            .sum();
        for alternate in &mut self.alt_lyrics {
            let mut used = 0;
            let byte = alternate
                .grapheme_indices(true)
                .find_map(|(byte, grapheme)| {
                    let found = used >= cells;
                    used += half_cells(grapheme);
                    found.then_some(byte)
                })
                .unwrap_or(alternate.len());
            next.alt_lyrics.push(alternate[byte..].to_owned());
            alternate.truncate(byte);
            alternate.truncate(alternate.trim_end().len());
        }
        Ok(next)
    }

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

    /// Remap existing chord anchors while always preserving valid UTF-16 scalar boundaries.
    pub fn edit_text(&mut self, text: &str) {
        let text = text.replace("\r\n", " ").replace(['\r', '\n'], " ");
        let text = text.trim_end();
        if self.text == text {
            return;
        }
        if !self.chords.is_empty() {
            let (old_chars, old_offsets) = char_utf16_offsets(&self.text);
            let (new_chars, new_offsets) = char_utf16_offsets(text);
            let old_utf16_len = *old_offsets.last().unwrap_or(&0);
            let new_utf16_len = *new_offsets.last().unwrap_or(&0);
            let anchors = matched_pairs(&old_chars, &new_chars);
            for chord in &mut self.chords {
                let raw_pos = chord.position.max(0) as usize;
                let mapped_utf16 = if old_chars.is_empty() {
                    snap_utf16_offset(raw_pos.min(new_utf16_len), &new_offsets)
                } else {
                    let old_idx = utf16_to_char_index(raw_pos.min(old_utf16_len), &old_offsets);
                    let new_idx = map_position(
                        old_idx,
                        chord.before_char,
                        old_chars.len(),
                        new_chars.len(),
                        &anchors,
                    );
                    new_offsets[new_idx.min(new_chars.len())]
                };
                chord.position = mapped_utf16 as i32;
            }
            self.chords
                .sort_by_key(|chord| (chord.position, !chord.before_char));
            self.chords
                .dedup_by_key(|chord| (chord.position, chord.before_char));
        }
        self.text = text.to_owned();
    }
}

pub fn align_alternate_lyric(primary: &str, alternate: &str) -> String {
    let alternate = alternate.replace(['\r', '\n'], "");
    let words: Vec<_> = primary.split_whitespace().collect();
    let alternate_words: Vec<_> = alternate.split_whitespace().collect();
    if words.len() < 2 || words.len() != alternate_words.len() {
        return alternate.trim_start().to_owned();
    }

    let mut aligned = String::new();
    let mut cursor = 0;
    let mut occupied = 0usize;
    for (index, (word, alternate_word)) in words.into_iter().zip(alternate_words).enumerate() {
        let start = cursor + primary[cursor..].find(word).unwrap();
        cursor = start + word.len();
        let column: usize = primary[..start].graphemes(true).map(half_cells).sum();
        let padding = column.saturating_sub(occupied).max(usize::from(index > 0));
        aligned.extend(std::iter::repeat_n(' ', padding));
        aligned.push_str(alternate_word);
        occupied += padding + alternate_word.graphemes(true).map(half_cells).sum::<usize>();
    }
    aligned
}

fn half_cells(grapheme: &str) -> usize {
    if grapheme.starts_with(|character: char| character > '\u{024f}') {
        2
    } else {
        1
    }
}

fn char_utf16_offsets(text: &str) -> (Vec<char>, Vec<usize>) {
    let mut chars = Vec::new();
    let mut offsets = Vec::with_capacity(text.len() + 1);
    let mut utf16 = 0usize;
    offsets.push(0);
    for ch in text.chars() {
        chars.push(ch);
        utf16 += ch.len_utf16();
        offsets.push(utf16);
    }
    (chars, offsets)
}

fn utf16_to_char_index(pos: usize, offsets: &[usize]) -> usize {
    let last = offsets.len().saturating_sub(1);
    if pos >= offsets[last] {
        return last;
    }
    offsets.partition_point(|&off| off <= pos).saturating_sub(1)
}

fn snap_utf16_offset(pos: usize, offsets: &[usize]) -> usize {
    offsets[utf16_to_char_index(pos, offsets)]
}

fn matched_pairs(old: &[char], new: &[char]) -> Vec<(usize, usize)> {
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
