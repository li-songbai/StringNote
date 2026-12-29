use crate::LyricLine;
use serde_json::Value;
use unicode_segmentation::UnicodeSegmentation;

impl LyricLine {
    pub(super) fn split_text(&mut self, text: &str, position: usize) -> Result<Self, &'static str> {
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

pub(super) fn half_cells(grapheme: &str) -> usize {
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

