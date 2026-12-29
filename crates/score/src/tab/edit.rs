use super::{
    MAX_COLUMNS, TabBar, TabBarPattern, TabColumnMark, TabColumnMeta, TabEdit, TabNote,
    TabPlacement, TabSection, ascii, validate::parse_meter,
};
use crate::Score;
use serde_json::Value;
use uuid::Uuid;

impl Score {
    pub fn edit_tab(&mut self, edit: TabEdit) -> Result<(), &'static str> {
        match edit {
            TabEdit::ImportAscii { section, text } => {
                let track = self.tab_sections.get_mut(section).ok_or("六线谱段不存在。")?;
                let columns = track.blank_bar().column_count;
                track.bars = ascii::parse(&text, columns)?;
            }
            TabEdit::ImportFragment { section, text } => {
                let document: Value = crate::decode_json(text.as_bytes())
                    .map_err(|_| "六线谱片段 JSON 格式无效。")?;
                if !document.get("Bars").or_else(|| document.get("bars")).is_some_and(Value::is_array) {
                    return Err("请选择包含小节的六线谱片段文件。");
                }
                let mut imported: TabSection = serde_json::from_value(document)
                    .map_err(|_| "六线谱片段的小节格式无效。")?;
                // Legacy fragments omit this key. New exports write null for "follow the song's capo".
                let fragment_capo = imported.other.remove("CapoFretOverride");
                if fragment_capo.as_ref().is_some_and(|value| {
                    !value.is_null() && value.as_u64().is_none_or(|fret| fret > 12)
                }) {
                    return Err("六线谱片段的变调夹须在 0–12。");
                }
                imported.columns_per_bar = if imported.columns_per_bar > 0 {
                    imported.columns_per_bar.clamp(4, MAX_COLUMNS)
                } else {
                    8
                };
                if imported.bars.is_empty() {
                    imported.bars.push(imported.blank_bar());
                }
                let track = self.tab_sections.get_mut(section).ok_or("六线谱段不存在。")?;
                track.bars = imported.bars;
                track.columns_per_bar = imported.columns_per_bar;
                // Replace the fragment's musical settings, not the receiving section's identity or placement.
                for key in ["TimeSignature", "OpenStringMidi", "ShowRhythmStems", "GpPlaybackOrder", "GpRouteBarCount"] {
                    if let Some(value) = imported.other.remove(key) {
                        track.other.insert(key.to_owned(), value);
                    } else {
                        track.other.remove(key);
                    }
                }
                if let Some(capo) = fragment_capo {
                    if capo.is_null() {
                        track.other.remove("CapoFretOverride");
                    } else {
                        track.other.insert("CapoFretOverride".into(), capo);
                    }
                }
            }
            TabEdit::InsertSection { placement, mut source } => {
                let (kind, title, anchor) = placement.location(self.lines.len())?;
                if source.bars.is_empty() {
                    return Err("请选择包含小节的六线谱段落。");
                }
                let section_capo = source.other.remove("CapoFretOverride");
                if section_capo.as_ref().is_some_and(|value| {
                    !value.is_null() && value.as_u64().is_none_or(|fret| fret > 12)
                }) {
                    return Err("六线谱段的变调夹须在 0–12。");
                }
                source.columns_per_bar = if source.columns_per_bar > 0 {
                    source.columns_per_bar.clamp(4, MAX_COLUMNS)
                } else {
                    8
                };
                for bar in &mut source.bars {
                    bar.column_count = if bar.column_count > 0 {
                        bar.column_count.clamp(1, MAX_COLUMNS)
                    } else {
                        source.columns_per_bar
                    };
                }
                if let Some(capo) = section_capo
                    && !capo.is_null()
                {
                    source.other.insert("CapoFretOverride".into(), capo);
                }
                source.other.insert("Id".into(), Uuid::new_v4().simple().to_string().into());
                source.other.insert("Kind".into(), kind.into());
                source.other.insert("InsertAfterLineIndex".into(), anchor.into());
                source.other.entry("Title".to_owned()).or_insert_with(|| title.into());
                self.tab_sections.push(source);
                self.other.insert("ShowTabSections".into(), true.into());
            }
            TabEdit::SetVisibility { visible } => {
                self.other.insert("ShowTabSections".into(), visible.into());
            }
            TabEdit::DuplicateSection { section } => {
                let mut copy = self.tab_sections.get(section).ok_or("六线谱段不存在。")?.clone();
                let title = copy.other.get("Title").and_then(Value::as_str)
                    .map(str::trim).filter(|title| !title.is_empty()).unwrap_or("六线谱");
                copy.other.insert("Title".into(), format!("{title} (副本)").into());
                copy.other.insert("Id".into(), Uuid::new_v4().to_string().into());
                self.tab_sections.push(copy);
            }
            TabEdit::AddSection { placement } => {
                let (kind, title, anchor) = placement.unwrap_or(TabPlacement::Outro).location(self.lines.len())?;
                let mut section = TabSection::default();
                section
                    .other
                    .insert("Id".into(), Uuid::new_v4().simple().to_string().into());
                section.other.insert("Kind".into(), kind.into());
                section.other.insert("Title".into(), title.into());
                section.other.insert("TimeSignature".into(), "4/4".into());
                section.other.insert(
                    "InsertAfterLineIndex".into(),
                    anchor.into(),
                );
                section.bars.push(TabBar::default());
                self.tab_sections.push(section);
                self.other.insert("ShowTabSections".into(), true.into());
            }
            TabEdit::ConfigureSection {
                section,
                title,
                placement,
                time_signature,
                show_rhythm_stems,
                open_string_midi,
            } => {
                let title = title.trim();
                if title.chars().any(char::is_control) {
                    return Err("谱段名称必须为单行文字。");
                }
                let meter = time_signature.as_deref().map(parse_meter).transpose()?;
                if open_string_midi.is_some_and(|pitches| pitches.iter().any(|&pitch| pitch > 127)) {
                    return Err("调弦需要六个有效的 MIDI 音高。");
                }
                let (kind, _, anchor) = placement.location(self.lines.len())?;
                let track = self
                    .tab_sections
                    .get_mut(section)
                    .ok_or("六线谱段不存在。")?;
                track.other.insert("Kind".into(), kind.into());
                track.other.insert("Title".into(), title.into());
                if let Some(meter) = meter {
                    track.other.insert("TimeSignature".into(), meter.unwrap_or_else(|| "4/4".into()).into());
                }
                if let Some(show) = show_rhythm_stems {
                    track.other.insert("ShowRhythmStems".into(), show.into());
                }
                if let Some(pitches) = open_string_midi {
                    track.other.insert("OpenStringMidi".into(), serde_json::json!(pitches));
                }
                track
                    .other
                    .insert("InsertAfterLineIndex".into(), anchor.into());
            }
            TabEdit::RemoveSection { section } => {
                if section >= self.tab_sections.len() {
                    return Err("六线谱段不存在。");
                }
                self.tab_sections.remove(section);
            }
            TabEdit::AddBar { section } => {
                let section = self
                    .tab_sections
                    .get_mut(section)
                    .ok_or("六线谱段不存在。")?;
                section.bars.push(section.blank_bar());
            }
            TabEdit::InsertBar { section, after_bar } => {
                let section = self
                    .tab_sections
                    .get_mut(section)
                    .ok_or("六线谱段不存在。")?;
                if after_bar >= section.bars.len() {
                    return Err("小节不存在。");
                }
                section.bars.insert(after_bar + 1, section.blank_bar());
            }
            TabEdit::DuplicateBar { section, bar } => {
                let section = self
                    .tab_sections
                    .get_mut(section)
                    .ok_or("六线谱段不存在。")?;
                let copy = section.bars.get(bar).ok_or("小节不存在。")?.clone();
                section.bars.insert(bar + 1, copy);
            }
            TabEdit::DuplicateBarBlock { section, start_bar, end_bar, after_bar } => {
                self.tab_sections.get_mut(section).ok_or("六线谱段不存在。")?
                    .duplicate_bar_block(start_bar, end_bar, after_bar)?;
            }
            TabEdit::PasteBar { section, bar, source } => {
                let section = self.tab_sections.get_mut(section).ok_or("六线谱段不存在。")?;
                section.bars.get_mut(bar).ok_or("小节不存在。")?.paste_from(source)?;
            }
            TabEdit::ClearBar { section, bar } => {
                let bar = self.tab_sections.get_mut(section).ok_or("六线谱段不存在。")?
                    .bars.get_mut(bar).ok_or("小节不存在。")?;
                bar.notes.clear();
                bar.column_metas.clear();
                bar.other.remove("ChordMarks");
            }
            TabEdit::RemoveBar { section, bar } => {
                let section = self
                    .tab_sections
                    .get_mut(section)
                    .ok_or("六线谱段不存在。")?;
                if bar >= section.bars.len() {
                    return Err("小节不存在。");
                }
                if section.bars.len() == 1 {
                    return Err("每个六线谱段须保留至少一个小节。");
                }
                section.bars.remove(bar);
            }
            TabEdit::ConfigureBar {
                section,
                bar,
                settings,
            } => {
                let track = self.tab_sections.get_mut(section).ok_or("六线谱段不存在。")?;
                let bar = track.bars.get_mut(bar).ok_or("小节不存在。")?;
                let had_imported_ordinal = bar.other.contains_key("GpRouteOrdinal");
                bar.configure(settings)?;
                if had_imported_ordinal && !bar.other.contains_key("GpRouteOrdinal") {
                    track.other.remove("GpPlaybackOrder");
                    track.other.remove("GpRouteBarCount");
                }
            }
            TabEdit::ShiftSlot { section, bar, column, insert } => {
                self.tab_sections.get_mut(section).ok_or("六线谱段不存在。")?
                    .shift_slot(bar, column, insert)?;
            }
            TabEdit::ResizeGrid { section, bar, columns } => {
                if !(1..=MAX_COLUMNS).contains(&columns) || (bar.is_none() && columns < 4) {
                    return Err("小节格数须在 1–64，整段须在 4–64。");
                }
                let track = self.tab_sections.get_mut(section).ok_or("六线谱段不存在。")?;
                let bars = if let Some(index) = bar {
                    std::slice::from_mut(track.bars.get_mut(index).ok_or("小节不存在。")?)
                } else {
                    track.columns_per_bar = columns;
                    track.bars.as_mut_slice()
                };
                for bar in bars {
                    bar.column_count = columns;
                    bar.notes.retain(|note| note.column < columns);
                    bar.column_metas.retain(|meta| meta.column < columns);
                    if let Some(marks) = bar.other.get_mut("ChordMarks").and_then(Value::as_array_mut) {
                        marks.retain(|mark| mark.get("Column").and_then(Value::as_i64)
                            .is_none_or(|column| column < i64::from(columns)));
                    }
                }
            }
            TabEdit::ApplyBarPattern { section, bar, pattern } => {
                let track = self.tab_sections.get_mut(section).ok_or("六线谱段不存在。")?;
                let columns = track.columns_for(track.bars.get(bar).ok_or("小节不存在。")?);
                let bar = &mut track.bars[bar];
                bar.notes.clear();
                bar.column_metas.clear();
                match pattern {
                    TabBarPattern::Strum44 => {
                        for (eighth, strum) in [(0, 1), (2, 1), (3, 2), (5, 2), (6, 1), (7, 2)] {
                            let column = eighth * columns / 8;
                            if bar.column_metas.last().is_some_and(|meta| meta.column == column) {
                                bar.column_metas.pop();
                            }
                            let mut meta = TabColumnMeta { column, ..TabColumnMeta::default() };
                            meta.other.insert("Strum".into(), strum.into());
                            bar.column_metas.push(meta);
                        }
                    }
                    TabBarPattern::Arpeggio44 | TabBarPattern::Arpeggio34 => {
                        let strings: &[i32] = if matches!(pattern, TabBarPattern::Arpeggio44) {
                            &[5, 3, 2, 3, 1, 3, 2, 3]
                        } else {
                            &[5, 3, 2, 1, 2, 3]
                        };
                        bar.notes.extend(strings.iter().take(columns as usize).enumerate().map(|(column, string)| {
                            TabNote { column: column as i32, string_index: string - 1, fret: "0".into(), ..TabNote::default() }
                        }));
                    }
                }
            }
            TabEdit::SetChordMark { section, bar, column, text } => {
                let text = text.trim();
                if text.chars().count() > 32 || text.chars().any(char::is_control) {
                    return Err("请输入 32 字以内的单行和弦标记。");
                }
                let bar = self.tab_bar_at(section, bar, column)?;
                let marks = bar.other.entry("ChordMarks".to_owned()).or_insert(Value::Array(Vec::new()));
                if marks.is_null() {
                    *marks = Value::Array(Vec::new());
                }
                let marks = marks.as_array_mut().ok_or("小节的和弦标记格式无效。")?;
                marks.retain(|mark| mark.get("Column").and_then(Value::as_i64) != Some(i64::from(column)));
                if !text.is_empty() {
                    marks.push(serde_json::json!({ "Column": column, "Text": text }));
                    marks.sort_by_key(|mark| mark.get("Column").and_then(Value::as_i64).unwrap_or(i64::MAX));
                }
            }
            TabEdit::SetFret {
                section,
                bar,
                column,
                string_index,
                fret,
            } => {
                if !(0..6).contains(&string_index) {
                    return Err("六线谱字位无效。");
                }
                self.tab_bar_at(section, bar, column)?
                    .set_fret(column, string_index, &fret)?;
            }
            TabEdit::SetRhythm {
                section,
                bar,
                column,
                duration,
                dotted,
                rest,
                expression,
            } => {
                if !matches!(duration, 0 | 1 | 2 | 4 | 8 | 16 | 32 | 64) {
                    return Err("请选择有效的音符时值。");
                }
                if expression.as_ref().is_some_and(|mark| {
                    !matches!(mark.tuplet, 0 | 2..=7) || mark.strum > 5
                }) {
                    return Err("请选择有效的连音组和扫弦标记。");
                }
                let bar = self.tab_bar_at(section, bar, column)?;
                let meta = bar.column_meta_mut(column);
                meta.is_rest = rest;
                meta.other.insert("Duration".into(), duration.into());
                meta.other.insert("Dotted".into(), dotted.into());
                if let Some(mark) = expression {
                    meta.other.insert("TupletGroup".into(), mark.tuplet.into());
                    meta.other.insert("Strum".into(), mark.strum.into());
                    meta.other.insert("Accent".into(), mark.accent.into());
                    meta.other.insert("PalmMute".into(), mark.palm_mute.into());
                    meta.other.insert("LetRing".into(), mark.let_ring.into());
                }
                if rest {
                    bar.notes.retain(|note| note.column != column);
                }
            }
            TabEdit::ToggleColumnMark { section, bar, column, mark } => {
                let bar = self.tab_bar_at(section, bar, column)?;
                let meta = bar.column_meta_mut(column);
                let key = match mark {
                    TabColumnMark::Dotted => "Dotted",
                    TabColumnMark::Accent => "Accent",
                    TabColumnMark::PalmMute => "PalmMute",
                    TabColumnMark::LetRing => "LetRing",
                    TabColumnMark::Rest => {
                        meta.is_rest = !meta.is_rest;
                        if meta.is_rest {
                            bar.notes.retain(|note| note.column != column);
                        }
                        return Ok(());
                    }
                };
                let current = meta.other.get(key).and_then(Value::as_bool).unwrap_or_default();
                meta.other.insert(key.into(), (!current).into());
            }
            TabEdit::MoveFret {
                section,
                bar,
                column,
                string_index,
                target_string,
            } => {
                self.move_tab_fret(section, bar, column, string_index, target_string)?;
            }
            TabEdit::SetArticulation {
                section,
                bar,
                column,
                string_index,
                technique,
                link,
                grace,
            } => {
                if !(0..6).contains(&string_index)
                    || technique.is_some_and(|value| !(0..=16).contains(&value))
                    || link.is_some_and(|value| !(0..=4).contains(&value))
                {
                    return Err("六线谱演奏标记无效。");
                }
                let bar = self.tab_bar_at(section, bar, column)?;
                let rest = bar.column_metas.iter().rev().find(|meta| meta.column == column)
                    .is_some_and(|meta| meta.is_rest);
                let note = bar
                    .notes
                    .iter_mut()
                    .rev()
                    .find(|note| {
                        note.column == column
                            && note.string_index == string_index
                            && !note.fret.trim().is_empty()
                    })
                    .ok_or("请先在该字位写入音符。")?;
                if let Some(grace) = grace {
                    if grace.fret.trim().is_empty() {
                        note.other.remove("GraceFret");
                        note.other.remove("GraceLink");
                    } else {
                        let fret = grace.fret.trim().parse::<u8>().ok().filter(|&fret| fret <= 36)
                            .ok_or("装饰音请输入 0 至 36 品。")?;
                        if rest || note.fret.trim().parse::<u8>().ok().filter(|&fret| fret <= 36).is_none() {
                            return Err("装饰音需要一个有品位的主音。");
                        }
                        if !(1..=4).contains(&grace.link) {
                            return Err("装饰音连接方式无效。");
                        }
                        note.other.insert("GraceFret".into(), fret.to_string().into());
                        note.other.insert("GraceLink".into(), grace.link.into());
                    }
                }
                if let Some(technique) = technique {
                    note.other.insert("Technique".into(), technique.into());
                }
                if let Some(link) = link {
                    note.other.insert("LinkToNext".into(), link.into());
                }
            }
            TabEdit::CycleNoteTechnique { section, bar, column, string_index, shortcut } => {
                if !(0..6).contains(&string_index) {
                    return Err("六线谱字位无效。");
                }
                let bar = self.tab_bar_at(section, bar, column)?;
                if let Some(note) = bar.notes.iter_mut().rev().find(|note| {
                    note.column == column && note.string_index == string_index
                        && !matches!(note.fret.trim(), "" | "/")
                }) {
                    let technique = shortcut.next(note.other.get("Technique"));
                    note.other.insert("Technique".into(), technique.into());
                    note.other.remove("BendCurve");
                }
            }
            TabEdit::SetConnectedFret { section, bar, column, string_index, fret, grace } => {
                if fret > 36 || !(0..6).contains(&string_index) {
                    return Err("六线谱字位或品位无效。");
                }
                let grace = grace.map(|grace| {
                    let fret = grace.fret.trim().parse::<u8>().ok().filter(|&fret| fret <= 36)
                        .ok_or("装饰音请输入 0 至 36 品。")?;
                    if !(1..=3).contains(&grace.link) {
                        return Err("装饰音连接方式无效。");
                    }
                    Ok::<_, &'static str>((fret, grace.link))
                }).transpose()?;
                let bar = self.tab_bar_at(section, bar, column)?;
                bar.set_fret(column, string_index, &fret.to_string())?;
                let note = bar.notes.iter_mut().rev()
                    .find(|note| note.column == column && note.string_index == string_index)
                    .ok_or("六线谱字位无效。")?;
                if let Some((fret, link)) = grace {
                    note.other.insert("GraceFret".into(), fret.to_string().into());
                    note.other.insert("GraceLink".into(), link.into());
                } else {
                    note.other.remove("GraceFret");
                    note.other.remove("GraceLink");
                    note.other.remove("BendCurve");
                    note.other.insert("Technique".into(), 8.into());
                }
            }
        }
        Ok(())
    }

    pub(super) fn tab_bar_at(
        &mut self,
        section: usize,
        bar: usize,
        column: i32,
    ) -> Result<&mut TabBar, &'static str> {
        let section = self
            .tab_sections
            .get_mut(section)
            .ok_or("六线谱段不存在。")?;
        let columns = section.columns_for(section.bars.get(bar).ok_or("小节不存在。")?);
        if !(0..columns).contains(&column) {
            return Err("六线谱字位无效。");
        }
        Ok(&mut section.bars[bar])
    }
}
