use super::anchor::half_cells;
use super::parts::{is_part_start, is_reference, part_starts_at};
use crate::Score;
use std::collections::{BTreeSet, HashMap, VecDeque};
use unicode_segmentation::UnicodeSegmentation;

impl Score {
    pub(super) fn merge_adjacent_lyrics(&mut self, index: usize) -> Result<(), &'static str> {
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

    pub(super) fn join_lyric_lines(&mut self, index: usize, separator: &str) -> Result<(), &'static str> {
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

    pub(super) fn replace_all_lyrics(&mut self, text: &str) -> Result<(), &'static str> {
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

    pub(super) fn auto_segment(&mut self) {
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
