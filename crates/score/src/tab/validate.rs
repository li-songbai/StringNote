use super::{MAX_COLUMNS, TabBar, TabBarSettings, TabColumnMeta, TabNote, TabSection};
use crate::Score;
use serde_json::Value;

impl Score {
    pub(super) fn move_tab_fret(
        &mut self,
        section: usize,
        bar: usize,
        column: i32,
        from: i32,
        to: i32,
    ) -> Result<(), &'static str> {
        if !(0..6).contains(&from) || !(0..6).contains(&to) || (from - to).abs() != 1 {
            return Err("请选择相邻琴弦。");
        }
        let track = self.tab_sections.get(section).ok_or("六线谱段不存在。")?;
        let tuning = track.open_string_midi();
        let linked = |note: &TabNote| {
            note.other
                .get("LinkToNext")
                .is_some_and(|link| !link.is_null() && link != 0 && link != "None")
        };
        let bars = track.bars.get(..=bar).ok_or("小节不存在。")?;
        let previous = |string_index| {
            bars.iter().enumerate().rev().find_map(|(index, measure)| {
                measure
                    .notes
                    .iter()
                    .filter(|note| {
                        note.string_index == string_index && (index < bar || note.column < column)
                    })
                    .max_by_key(|note| note.column)
            })
        };
        if previous(from).is_some_and(linked) || previous(to).is_some_and(linked) {
            return Err("请先处理前一音符的连音标记。");
        }
        let measure = self.tab_bar_at(section, bar, column)?;
        if measure.notes.iter().any(|note| {
            note.column == column && note.string_index == to && !note.fret.trim().is_empty()
        }) {
            return Err("目标弦在同一拍已有音符。");
        }
        let note = measure
            .notes
            .iter_mut()
            .rev()
            .find(|note| note.column == column && note.string_index == from)
            .ok_or("请先选择一个音符。")?;
        if linked(note)
            || note
                .other
                .get("GraceFret")
                .and_then(Value::as_str)
                .is_some_and(|fret| !fret.trim().is_empty())
            || note.other.get("Technique").is_some_and(|value| {
                value == 4
                    || value == 5
                    || value == 16
                    || value == "NaturalHarmonic"
                    || value == "ArtificialHarmonic"
                    || value == "PinchHarmonic"
            })
        {
            return Err("此音的连音、倚音或泛音需要手动换把。");
        }
        let fret: i32 = note
            .fret
            .trim()
            .parse()
            .map_err(|_| "只有有品位的音符可以同音换把。")?;
        if !(0..=36).contains(&fret) {
            return Err("当前品位无效。");
        }
        let target =
            fret + i32::from(tuning[(5 - from) as usize]) - i32::from(tuning[(5 - to) as usize]);
        if !(0..=36).contains(&target) {
            return Err("相邻弦上没有可用的同音品位。");
        }
        note.string_index = to;
        note.fret = target.to_string();
        Ok(())
    }

}

impl TabSection {
    pub(super) fn shift_slot(&mut self, bar: usize, column: i32, insert: bool) -> Result<(), &'static str> {
        #[derive(Default)]
        struct Slot {
            notes: Vec<TabNote>,
            rhythm: Vec<TabColumnMeta>,
            chords: Vec<Value>,
        }

        let first = self.bars.get(bar).ok_or("小节不存在。")?;
        if !(0..self.columns_for(first)).contains(&column) {
            return Err("六线谱字位无效。");
        }
        if self.bars[bar..].iter().any(|bar| {
            bar.other.get("ChordMarks").is_some_and(|marks| !marks.is_null() && !marks.is_array())
        }) {
            return Err("后续小节的和弦标记格式无效。");
        }
        let mut widths: Vec<_> = self.bars[bar..].iter().map(|bar| self.columns_for(bar) as usize).collect();
        let mut slots: Vec<_> = (0..widths.iter().sum::<usize>()).map(|_| Slot::default()).collect();
        let mut offset = 0;
        for (measure, &width) in self.bars[bar..].iter_mut().zip(&widths) {
            let slot_index = |column: i32| (0..width as i32).contains(&column).then(|| offset + column as usize);
            measure.notes = std::mem::take(&mut measure.notes).into_iter().filter_map(|note| {
                if let Some(at) = slot_index(note.column) {
                    slots[at].notes.push(note);
                    None
                } else { Some(note) }
            }).collect();
            measure.column_metas = std::mem::take(&mut measure.column_metas).into_iter().filter_map(|meta| {
                if let Some(at) = slot_index(meta.column) {
                    slots[at].rhythm.push(meta);
                    None
                } else { Some(meta) }
            }).collect();
            if let Some(marks) = measure.other.get_mut("ChordMarks").and_then(Value::as_array_mut) {
                *marks = std::mem::take(marks).into_iter().filter_map(|mark| {
                    if let Some(at) = mark.get("Column").and_then(Value::as_i64)
                        .and_then(|column| i32::try_from(column).ok()).and_then(slot_index) {
                        slots[at].chords.push(mark);
                        None
                    } else { Some(mark) }
                }).collect();
            }
            offset += width;
        }
        if insert {
            let last = slots.last().unwrap();
            if !last.notes.is_empty() || !last.rhythm.is_empty() || !last.chords.is_empty() {
                let extra = self.blank_bar();
                let width = extra.column_count as usize;
                widths.push(width);
                self.bars.push(extra);
                slots.resize_with(slots.len() + width, Slot::default);
            }
            slots.insert(column as usize, Slot::default());
            slots.pop();
        } else {
            slots.remove(column as usize);
            slots.push(Slot::default());
        }
        let mut slots = slots.into_iter();
        for (measure, width) in self.bars[bar..].iter_mut().zip(widths) {
            for (column, slot) in slots.by_ref().take(width).enumerate() {
                measure.notes.extend(slot.notes.into_iter().map(|mut note| { note.column = column as i32; note }));
                measure.column_metas.extend(slot.rhythm.into_iter().map(|mut meta| { meta.column = column as i32; meta }));
                if !slot.chords.is_empty() {
                    let marks = measure.other.entry("ChordMarks".to_owned()).or_insert(Value::Array(Vec::new()));
                    if !marks.is_array() { *marks = Value::Array(Vec::new()); }
                    if let Some(array) = marks.as_array_mut() {
                        array.extend(slot.chords.into_iter().map(|mut mark| {
                            mark["Column"] = column.into();
                            mark
                        }));
                    }
                }
            }
        }
        Ok(())
    }

    pub(super) fn columns_for(&self, bar: &TabBar) -> i32 {
        if bar.column_count > 0 {
            bar.column_count.min(MAX_COLUMNS)
        } else if self.columns_per_bar > 0 {
            self.columns_per_bar.clamp(4, MAX_COLUMNS)
        } else {
            8
        }
    }

    pub(super) fn blank_bar(&self) -> TabBar {
        TabBar {
            column_count: if self.columns_per_bar > 0 {
                self.columns_per_bar.clamp(4, MAX_COLUMNS)
            } else {
                8
            },
            ..TabBar::default()
        }
    }
}

pub(super) fn parse_meter(raw: &str) -> Result<Option<String>, &'static str> {
    let meter = raw.trim();
    if meter.is_empty() {
        return Ok(None);
    }
    let (beats, unit) = meter.split_once('/').ok_or("拍号格式为 4/4 或 6/8。")?;
    let beats = beats.trim().parse::<u8>().ok().filter(|value| (1..=64).contains(value));
    let unit = unit.trim().parse::<u8>().ok()
        .filter(|value| matches!(value, 1 | 2 | 4 | 8 | 16 | 32 | 64));
    let (Some(beats), Some(unit)) = (beats, unit) else {
        return Err("拍号无效。");
    };
    Ok(Some(format!("{beats}/{unit}")))
}

impl TabBar {
    pub(super) fn column_meta_mut(&mut self, column: i32) -> &mut TabColumnMeta {
        let index = self.column_metas.iter().rposition(|meta| meta.column == column)
            .unwrap_or_else(|| {
                self.column_metas.push(TabColumnMeta {
                    column,
                    ..TabColumnMeta::default()
                });
                self.column_metas.len() - 1
            });
        &mut self.column_metas[index]
    }

    pub(super) fn paste_from(&mut self, source: Self) -> Result<(), &'static str> {
        let columns = source.column_count;
        if !(1..=MAX_COLUMNS).contains(&columns) {
            return Err("复制的小节格数须在 1–64。");
        }
        let valid_column = |column| (0..columns).contains(&column);
        if source.notes.iter().any(|note| !valid_column(note.column))
            || source.column_metas.iter().any(|meta| !valid_column(meta.column))
        {
            return Err("复制的小节包含超出网格的音符或时值。");
        }
        if let Some(marks) = source.other.get("ChordMarks").filter(|value| !value.is_null())
            && marks.as_array().ok_or("复制的小节和弦标记格式无效。")?.iter().any(|mark| {
                !mark.get("Column").and_then(Value::as_i64)
                    .is_some_and(|column| (0..i64::from(columns)).contains(&column))
            })
        {
            return Err("复制的小节和弦字位无效。");
        }
        // Keep positions at the copied resolution: rounding onto a coarser grid can collapse distinct notes.
        self.column_count = columns;
        self.notes = source.notes;
        self.column_metas = source.column_metas;
        let repeat_keys = ["RepeatStart", "RepeatEnd", "RepeatCount", "AlternateEnding", "AlternateEndingMask"];
        if repeat_keys.iter().any(|&key| self.other.get(key) != source.other.get(key)) {
            self.other.remove("GpRouteOrdinal");
        }
        for key in ["ChordMarks", "TimeSignature", "PickupTicks", "Marker"].into_iter().chain(repeat_keys) {
            if let Some(value) = source.other.get(key) {
                self.other.insert(key.into(), value.clone());
            } else {
                self.other.remove(key);
            }
        }
        Ok(())
    }

    pub(super) fn configure(&mut self, settings: TabBarSettings) -> Result<(), &'static str> {
        let marker = settings.marker.trim();
        if marker.chars().any(char::is_control) {
            return Err("小节标记必须为单行文字。");
        }
        let meter = parse_meter(&settings.time_signature)?.map_or(Value::Null, Value::String);
        if !(2..=16).contains(&settings.repeat_count)
            || !(0..=2).contains(&settings.alternate_ending)
        {
            return Err("反复次数或房号无效。");
        }
        let kept_mask = settings.preserve_imported_ending && settings.alternate_ending == 0
            && self.other.get("AlternateEndingMask").and_then(Value::as_u64)
                .is_some_and(|mask| (1..=u8::MAX as u64).contains(&mask));
        let mask_changed = !kept_mask && self.other.contains_key("AlternateEndingMask");
        let repeat_changed = mask_changed || self.other.get("RepeatStart").and_then(Value::as_bool).unwrap_or(false) != settings.repeat_start
            || self.other.get("RepeatEnd").and_then(Value::as_bool).unwrap_or(false) != settings.repeat_end
            || self.other.get("RepeatCount").and_then(Value::as_i64).unwrap_or(2) != i64::from(settings.repeat_count)
            || self.other.get("AlternateEnding").and_then(Value::as_i64).unwrap_or(0) != i64::from(settings.alternate_ending);
        if repeat_changed {
            self.other.remove("GpRouteOrdinal");
        }
        if !kept_mask {
            self.other.remove("AlternateEndingMask");
        }
        for (name, value) in [
            ("Marker", marker.into()),
            ("TimeSignature", meter),
            ("RepeatStart", settings.repeat_start.into()),
            ("RepeatEnd", settings.repeat_end.into()),
            ("RepeatCount", settings.repeat_count.into()),
            ("AlternateEnding", settings.alternate_ending.into()),
        ] {
            self.other.insert(name.into(), value);
        }
        Ok(())
    }

    pub(super) fn set_fret(&mut self, column: i32, string_index: i32, fret: &str) -> Result<(), &'static str> {
        let fret = fret.trim();
        let matches = |note: &TabNote| note.column == column && note.string_index == string_index;
        if fret.is_empty() {
            self.notes.retain(|note| !matches(note));
            return Ok(());
        }
        let existing = self.notes.iter().rposition(matches);
        if let Some(index) = existing
            && self.notes[index].fret == fret
        {
            return Ok(());
        }
        let value = if matches!(fret, "x" | "X") {
            "x".to_owned()
        } else {
            fret.parse::<u8>()
                .ok()
                .filter(|value| *value <= 36)
                .ok_or("请输入 0 至 36 品、闷音 x，或留空删除音符。")?
                .to_string()
        };
        for meta in self
            .column_metas
            .iter_mut()
            .filter(|meta| meta.column == column)
        {
            meta.is_rest = false;
        }
        if let Some(index) = existing {
            self.notes[index].fret = value;
        } else {
            self.notes.push(TabNote {
                column,
                string_index,
                fret: value,
                ..TabNote::default()
            });
        }
        Ok(())
    }
}

