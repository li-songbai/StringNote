use crate::{ChordPlacement, LyricLine, Score};
use crate::tab::{TabBar, TabColumnMeta, TabNote, TabSection};
use serde_json::{Value, json};
use std::io;

pub(super) struct Reader<'a> {
    pub(super) bytes: &'a [u8],
    pub(super) encoding: &'static encoding_rs::Encoding,
}

fn invalid() -> io::Error {
    io::Error::new(io::ErrorKind::InvalidData, "旧版 v2 口令正文无效。")
}

impl Reader<'_> {
    pub(super) fn tabs(&mut self, version: u8) -> io::Result<Vec<TabSection>> {
        let mut sections = Vec::new();
        let mut remaining = 32 * 1024 * 1024_usize;
        for _ in 0..self.count(500)? {
            let flags = self.byte()?;
            let title = self.string()?;
            let anchor = if flags & 0x20 != 0 { self.signed()? } else { -1 };
            let meter = if flags & 4 != 0 { self.string()? } else { "4/4".into() };
            let columns = if flags & 8 != 0 {
                let raw = self.unsigned()?;
                if !(1..=64).contains(&raw) { return Err(invalid()); }
                raw as i32
            } else { 8 };
            let mut section = TabSection { columns_per_bar: columns, ..TabSection::default() };
            section.other.extend([
                ("Id".into(), uuid::Uuid::new_v4().simple().to_string().into()),
                ("Kind".into(), (flags & 3).into()), ("Title".into(), title.into()),
                ("InsertAfterLineIndex".into(), anchor.into()), ("TimeSignature".into(), meter.into()),
                ("ShowRhythmStems".into(), (flags & 0x10 == 0).into()),
            ]);
            let mut bar_sizes = Vec::new();
            for _ in 0..self.count(5_000)? {
                let bar_flags = self.byte()?;
                let (bar, size) = if bar_flags & 0x80 != 0 {
                    let index = self.unsigned()? as usize;
                    let size = *bar_sizes.get(index).ok_or_else(invalid)?;
                    if size > remaining { return Err(invalid()); }
                    (section.bars[index].clone(), size)
                } else {
                    let bar = self.bar(version, flags, bar_flags, columns)?;
                    let size = serde_json::to_vec(&bar).map_err(io::Error::other)?.len();
                    (bar, size)
                };
                remaining = remaining.checked_sub(size).ok_or_else(invalid)?;
                section.bars.push(bar);
                bar_sizes.push(size);
            }
            sections.push(section);
        }
        if version >= 5 {
            for section in &mut sections {
                let flags = self.byte()?;
                if flags > 3 { return Err(invalid()); }
                if flags & 1 != 0 {
                    section.other.insert("OpenStringMidi".into(), json!(self.take(6)?));
                }
                if flags & 2 != 0 {
                    for bar in &mut section.bars {
                        let ticks = self.unsigned()?;
                        if (1..=i32::MAX as u32).contains(&ticks) {
                            bar.other.insert("PickupTicks".into(), ticks.into());
                        }
                    }
                }
            }
        }
        Ok(sections)
    }

    fn bar(&mut self, version: u8, section_flags: u8, flags: u8, default_columns: i32) -> io::Result<TabBar> {
        let columns = if flags & 1 != 0 {
            let raw = self.unsigned()?;
            if !(1..=64).contains(&raw) { return Err(invalid()); }
            raw as i32
        } else { default_columns };
        let repeat_count = if flags & 8 != 0 { self.signed()? } else { 2 };
        let ending = if flags & 0x10 != 0 { self.signed()? } else { 0 };
        let mut bar = TabBar { column_count: columns, ..TabBar::default() };
        bar.other.extend([
            ("RepeatStart".into(), (flags & 2 != 0).into()), ("RepeatEnd".into(), (flags & 4 != 0).into()),
            ("RepeatCount".into(), repeat_count.into()), ("AlternateEnding".into(), ending.into()),
        ]);
        if section_flags & 0x40 != 0 {
            let meter = self.string()?;
            if !meter.is_empty() { bar.other.insert("TimeSignature".into(), meter.into()); }
        }
        bar.notes = self.notes()?;
        if flags & 0x20 != 0 {
            let mut marks = Vec::new();
            let mut column = 0_i32;
            for _ in 0..self.count(5_000)? {
                column = column.checked_add(self.signed()?).ok_or_else(invalid)?;
                marks.push(json!({ "Column": column, "Text": self.string()? }));
            }
            bar.other.insert("ChordMarks".into(), marks.into());
        }
        if flags & 0x40 != 0 { bar.column_metas = self.rhythm()?; }
        if version >= 4 && section_flags & 0x80 != 0 {
            let marker = self.string()?;
            if !marker.is_empty() { bar.other.insert("Marker".into(), marker.into()); }
            for _ in 0..self.count(bar.notes.len())? {
                let note = bar.notes.get_mut(self.unsigned()? as usize).ok_or_else(invalid)?;
                let count = self.count(64)?;
                if count == 0 { return Err(invalid()); }
                let mut curve = Vec::with_capacity(count);
                for _ in 0..count {
                    let position = self.float()?;
                    let semitones = self.float()?;
                    curve.push(json!({ "Position": position, "Semitones": semitones }));
                }
                note.other.insert("BendCurve".into(), Value::Array(curve));
            }
        }
        Ok(bar)
    }

    fn columns(&mut self, count: usize) -> io::Result<Vec<i32>> {
        let mut column = 0_i32;
        (0..count).map(|_| {
            column = column.checked_add(self.signed()?).ok_or_else(invalid)?;
            Ok(column)
        }).collect()
    }

    fn notes(&mut self) -> io::Result<Vec<TabNote>> {
        let count = self.count(5_000)?;
        if count == 0 { return Ok(Vec::new()); }
        let columns = self.columns(count)?;
        let strings = self.take(count)?.to_vec();
        let frets = self.take(count)?.to_vec();
        let mut notes = Vec::with_capacity(count);
        for ((column, string), code) in columns.into_iter().zip(strings).zip(frets) {
            if string >= 6 { return Err(invalid()); }
            let fret = match code {
                25 => "X".into(), 26 => "x".into(), 27 => self.string()?, value => value.to_string(),
            };
            notes.push(TabNote { column, string_index: i32::from(string), fret, ..TabNote::default() });
        }
        if self.byte()? != 0 {
            let masks = self.take(count)?.to_vec();
            for (note, &mask) in notes.iter_mut().zip(&masks) {
                note.other.insert("LinkToNext".into(), (mask & 7).into());
                if mask & 8 != 0 { note.other.insert("Technique".into(), self.byte()?.into()); }
            }
            for (note, mask) in notes.iter_mut().zip(masks) {
                if mask & 0x10 != 0 {
                    note.other.insert("GraceLink".into(), self.byte()?.into());
                    note.other.insert("GraceFret".into(), self.string()?.into());
                }
            }
        }
        Ok(notes)
    }

    fn rhythm(&mut self) -> io::Result<Vec<TabColumnMeta>> {
        let count = self.count(5_000)?;
        let columns = self.columns(count)?;
        let flags = self.take(count)?.to_vec();
        let mut rhythm = Vec::with_capacity(count);
        for (column, &flag) in columns.into_iter().zip(&flags) {
            let mut meta = TabColumnMeta { column, is_rest: flag & 2 != 0, ..TabColumnMeta::default() };
            for (key, bit) in [("Dotted", 1), ("PalmMute", 4), ("LetRing", 8), ("Accent", 16)] {
                if flag & bit != 0 { meta.other.insert(key.into(), true.into()); }
            }
            rhythm.push(meta);
        }
        for (key, bit) in [("Duration", 0x20), ("Strum", 0x40), ("TupletGroup", 0x80)] {
            for (meta, &flag) in rhythm.iter_mut().zip(&flags) {
                if flag & bit != 0 {
                    let value = if bit == 0x80 { self.signed()? } else { i32::from(self.byte()?) };
                    meta.other.insert(key.into(), value.into());
                }
            }
        }
        Ok(rhythm)
    }

    fn float(&mut self) -> io::Result<f64> {
        let value = f64::from_le_bytes(self.take(8)?.try_into().unwrap());
        if value.is_finite() { Ok(value) } else { Err(invalid()) }
    }

    fn take(&mut self, length: usize) -> io::Result<&[u8]> {
        let (part, remaining) = self.bytes.split_at_checked(length).ok_or_else(invalid)?;
        self.bytes = remaining;
        Ok(part)
    }

    fn byte(&mut self) -> io::Result<u8> {
        Ok(self.take(1)?[0])
    }

    fn unsigned(&mut self) -> io::Result<u32> {
        let mut value = 0;
        for shift in (0..=28).step_by(7) {
            let byte = self.byte()?;
            if shift == 28 && byte > 15 {
                return Err(invalid());
            }
            value |= u32::from(byte & 0x7f) << shift;
            if byte & 0x80 == 0 {
                return Ok(value);
            }
        }
        Err(invalid())
    }

    fn count(&mut self, limit: usize) -> io::Result<usize> {
        let length = self.unsigned()? as usize;
        if length > limit { Err(invalid()) } else { Ok(length) }
    }

    fn signed(&mut self) -> io::Result<i32> {
        Ok(zigzag(self.unsigned()?))
    }

    fn string(&mut self) -> io::Result<String> {
        let length = self.unsigned()? as usize;
        let encoding = self.encoding;
        let bytes = self.take(length)?;
        encoding.decode_without_bom_handling_and_without_replacement(bytes)
            .map(|decoded| decoded.into_owned()).ok_or_else(invalid)
    }

    pub(super) fn heading(&mut self) -> io::Result<Score> {
        let flags = self.byte()?;
        let display = if flags & 0x80 != 0 {
            match self.byte()? {
                1 => "diagram".into(),
                2 => "first-diagram".into(),
                3 => self.string()?,
                _ => "name".into(),
            }
        } else {
            "name".into()
        };
        let title = self.string()?;
        let artist = self.string()?;
        let selected_key = self.string()?;
        let original_key = if flags & 1 != 0 { self.string()? } else { selected_key.clone() };
        let capo = if flags & 2 != 0 { self.string()? } else { String::new() };
        let bpm = if flags & 4 != 0 { self.unsigned()? } else { 0 };
        let category = match self.byte()? {
            1 => "指弹".into(),
            2 => "电吉他solo".into(),
            255 => self.string()?,
            _ => "弹唱".into(),
        };
        let mut score = Score { title, selected_key, original_key, ..Score::default() };
        score.other.extend([
            ("Artist".into(), artist.into()), ("Capo".into(), capo.into()), ("Bpm".into(), bpm.into()),
            ("Category".into(), category.into()), ("ChordDisplayMode".into(), display.into()),
            ("ColumnMode".into(), ((flags >> 5) & 3).into()), ("ShowChordGuide".into(), (flags & 8 != 0).into()),
            ("ShowTabSections".into(), (flags & 0x10 == 0).into()),
        ]);
        Ok(score)
    }

    fn sparse_lines(
        &mut self,
        lines: &mut [LyricLine],
        mut read: impl FnMut(&mut Self, &mut LyricLine) -> io::Result<()>,
    ) -> io::Result<()> {
        let mut index = 0_usize;
        for _ in 0..self.count(lines.len())? {
            index = index.checked_add(self.unsigned()? as usize).ok_or_else(invalid)?;
            read(self, lines.get_mut(index).ok_or_else(invalid)?)?;
        }
        Ok(())
    }

    pub(super) fn lyrics(&mut self) -> io::Result<Vec<LyricLine>> {
        let line_count = self.count(50_000)?;
        if line_count == 0 {
            return Ok(Vec::new());
        }
        let texts = if self.byte()? == 0 {
            let joined = self.string()?;
            let lines = joined.split('\n').map(str::to_owned).collect::<Vec<_>>();
            if lines.len() != line_count { return Err(invalid()); }
            lines
        } else {
            (0..line_count).map(|_| self.string()).collect::<io::Result<_>>()?
        };
        let mut lines: Vec<_> = texts.into_iter()
            .map(|text| LyricLine { text, ..LyricLine::default() }).collect();
        self.sparse_lines(&mut lines, |r, line| {
            line.other.insert("PartTitle".into(), r.string()?.into());
            Ok(())
        })?;
        self.sparse_lines(&mut lines, |r, line| {
            line.other.insert("RepeatCount".into(), r.signed()?.into());
            Ok(())
        })?;
        self.sparse_lines(&mut lines, |_, line| {
            line.other.insert("IsReferenceLine".into(), true.into());
            Ok(())
        })?;
        self.sparse_lines(&mut lines, |r, line| {
            line.alt_lyrics = (0..r.count(r.bytes.len())?).map(|_| r.string()).collect::<io::Result<_>>()?;
            Ok(())
        })?;
        self.chords(&mut lines)?;
        Ok(lines)
    }

    fn chords(&mut self, lines: &mut [LyricLine]) -> io::Result<()> {
        const MAX_CHORD_DICT_ENTRY: usize = 256;
        const MAX_CHORDS_EXPANDED_BYTES: usize = 4 * 1024 * 1024;
        let dict = (0..self.count(self.bytes.len())?)
            .map(|_| {
                let entry = self.string()?;
                if entry.len() > MAX_CHORD_DICT_ENTRY {
                    return Err(invalid());
                }
                Ok(entry)
            })
            .collect::<io::Result<Vec<_>>>()?;
        let counts = (0..lines.len()).map(|_| self.count(self.bytes.len())).collect::<io::Result<Vec<_>>>()?;
        let total = counts.iter().try_fold(0_usize, |sum, &count| sum.checked_add(count)).ok_or_else(invalid)?;
        if total > self.bytes.len() / 2 {
            return Err(invalid());
        }
        let indices = (0..total).map(|_| self.unsigned()).collect::<io::Result<Vec<_>>>()?;
        let mut indices = indices.into_iter();
        let mut remaining = MAX_CHORDS_EXPANDED_BYTES;
        for (line, count) in lines.iter_mut().zip(counts) {
            let mut position = 0_i32;
            for index in indices.by_ref().take(count) {
                let entry = dict.get(index as usize).ok_or_else(invalid)?;
                remaining = remaining
                    .checked_sub(entry.len().saturating_add(64))
                    .ok_or_else(invalid)?;
                let (name, shape_id) = entry.split_once('\t').unwrap_or((entry, ""));
                let packed = self.unsigned()?;
                position = position.checked_add(zigzag(packed >> 1)).ok_or_else(invalid)?;
                line.chords.push(ChordPlacement {
                    name: name.into(),
                    shape_id: shape_id.into(),
                    position,
                    before_char: packed & 1 != 0,
                    ..ChordPlacement::default()
                });
            }
        }
        Ok(())
    }
}

fn zigzag(value: u32) -> i32 {
    ((value >> 1) as i32) ^ -((value & 1) as i32)
}
