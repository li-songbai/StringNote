use super::PartSource;
use super::anchor::align_alternate_lyric;
use crate::{LyricLine, Score};
use serde_json::Value;
use std::collections::BTreeSet;

impl Score {
    pub(super) fn fold_duplicate_part(&mut self, source: usize, duplicate: usize) -> Result<(), &'static str> {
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

    pub(super) fn copy_part_chords(&mut self, starts: Vec<usize>) -> Result<(), &'static str> {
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

    pub(super) fn expand_stacked(&mut self, selected: Option<usize>) -> Result<(), &'static str> {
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

    pub(super) fn stack_selected_parts(&mut self, starts: Vec<usize>) -> Result<(), &'static str> {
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

    pub(super) fn stack_parts(&mut self, target: usize, source: usize) -> Result<(), &'static str> {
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

pub(crate) fn part_starts_at(lines: &[LyricLine], index: usize) -> bool {
    index == 0
        || is_part_start(&lines[index])
        || is_reference(&lines[index])
        || is_reference(&lines[index - 1])
}

pub(super) fn part_title<'a>(line: &'a LyricLine, fallback: &'a str) -> &'a str {
    line.other
        .get("PartTitle")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|title| !title.is_empty())
        .unwrap_or(fallback)
}

pub(super) fn make_part(lines: &[LyricLine], source: PartSource) -> Result<Vec<LyricLine>, &'static str> {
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

pub(super) fn is_reference(line: &LyricLine) -> bool {
    line.other.get("IsReferenceLine").and_then(Value::as_bool) == Some(true)
}

pub(super) fn nonempty_title(value: &Value) -> bool {
    value.as_str().is_some_and(|title| !title.trim().is_empty())
}

pub(super) fn is_part_start(line: &LyricLine) -> bool {
    line.other.get("PartTitle").is_some_and(nonempty_title)
}

