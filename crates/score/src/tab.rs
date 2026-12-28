use crate::Score;
use serde::{Deserialize, Deserializer, Serialize};
use serde_json::{Map, Value};
use uuid::Uuid;

mod ascii;
mod block;
mod expression;
mod playback;
pub use expression::{TabPitchEffect, TabStrike, TabTechniqueShortcut};
pub use playback::{TabPlaybackLink, TabPlaybackNote, TabPlaybackStep};

const MAX_COLUMNS: i32 = 64;

pub(crate) fn null_as_default<'de, D: Deserializer<'de>, T: Deserialize<'de> + Default>(
    source: D,
) -> Result<T, D::Error> {
    Ok(Option::deserialize(source)?.unwrap_or_default())
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "PascalCase")]
pub struct TabSection {
    #[serde(alias = "bars", deserialize_with = "null_as_default")]
    pub bars: Vec<TabBar>,
    #[serde(alias = "columnsPerBar")]
    pub columns_per_bar: i32,
    #[serde(flatten)]
    pub(super) other: Map<String, Value>,
}

impl Default for TabSection {
    fn default() -> Self {
        Self {
            bars: Vec::new(),
            columns_per_bar: 8,
            other: Map::new(),
        }
    }
}

impl TabSection {
    pub(super) fn is_interlude_at(&self, index: usize) -> bool {
        self.other
            .get("Kind")
            .is_some_and(|kind| kind == 1 || kind == "Interlude")
            && self
                .other
                .get("InsertAfterLineIndex")
                .and_then(Value::as_u64)
                == Some(index as u64)
    }

    fn open_string_midi(&self) -> [u8; 6] {
        let standard = [40, 45, 50, 55, 59, 64];
        let Some(values) = self.other.get("OpenStringMidi").and_then(Value::as_array) else {
            return standard;
        };
        let Ok(values) = <&[Value; 6]>::try_from(values.as_slice()) else {
            return standard;
        };
        let pitches = values.each_ref().map(|value| {
            value
                .as_u64()
                .filter(|&pitch| pitch <= 127)
                .map(|pitch| pitch as u8)
        });
        if let [Some(a), Some(b), Some(c), Some(d), Some(e), Some(f)] = pitches {
            [a, b, c, d, e, f]
        } else {
            standard
        }
    }

    pub(super) fn place_appended(
        &mut self,
        line_offset: usize,
        incoming_lines: usize,
        preserve_intro: bool,
    ) {
        let kind = self.other.get("Kind");
        if kind.and_then(Value::as_i64) == Some(2) || kind.and_then(Value::as_str) == Some("Outro")
        {
            return;
        }
        let interlude = kind.and_then(Value::as_i64) == Some(1)
            || kind.and_then(Value::as_str) == Some("Interlude");
        if interlude {
            let index = self
                .other
                .get("InsertAfterLineIndex")
                .and_then(Value::as_i64)
                .unwrap_or(0);
            let total_lines = line_offset + incoming_lines;
            if total_lines == 0 {
                self.other.insert("Kind".into(), "Intro".into());
            }
            let anchor = if index < 0 {
                line_offset as i64 - 1
            } else {
                ((line_offset + (index as usize).min(incoming_lines)) as i64)
                    .min(total_lines as i64 - 1)
            };
            self.other
                .insert("InsertAfterLineIndex".into(), anchor.into());
        } else if line_offset > 0 && !preserve_intro {
            self.other.insert("Kind".into(), "Interlude".into());
            self.other.insert(
                "InsertAfterLineIndex".into(),
                (line_offset as i64 - 1).into(),
            );
        }
    }

    pub(super) fn remap_interlude(
        &mut self,
        old_len: usize,
        new_len: usize,
        remap: impl FnOnce(usize) -> usize,
    ) {
        let Some(kind) = self.other.get("Kind") else {
            return;
        };
        if kind.as_i64() != Some(1) && kind.as_str() != Some("Interlude") {
            return;
        }
        let Some(index) = self
            .other
            .get("InsertAfterLineIndex")
            .and_then(Value::as_u64)
        else {
            return;
        };
        let mapped = if old_len == 0 || new_len == 0 {
            -1
        } else if index >= old_len as u64 {
            new_len as i64
        } else {
            remap(index as usize) as i64
        };
        self.other
            .insert("InsertAfterLineIndex".into(), mapped.into());
    }
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "PascalCase")]
pub struct TabBar {
    #[serde(alias = "columnCount")]
    pub column_count: i32,
    #[serde(alias = "notes", deserialize_with = "null_as_default")]
    pub notes: Vec<TabNote>,
    #[serde(alias = "columnMetas", deserialize_with = "null_as_default")]
    pub column_metas: Vec<TabColumnMeta>,
    #[serde(flatten)]
    pub(super) other: Map<String, Value>,
}

impl Default for TabBar {
    fn default() -> Self {
        Self {
            column_count: 8,
            notes: Vec::new(),
            column_metas: Vec::new(),
            other: Map::new(),
        }
    }
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "PascalCase")]
pub struct TabNote {
    #[serde(alias = "column")]
    pub column: i32,
    #[serde(alias = "stringIndex")]
    pub string_index: i32,
    #[serde(alias = "fret", deserialize_with = "null_as_default")]
    pub fret: String,
    #[serde(flatten)]
    pub(super) other: Map<String, Value>,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "PascalCase")]
pub struct TabColumnMeta {
    #[serde(alias = "column")]
    pub column: i32,
    #[serde(alias = "isRest", deserialize_with = "null_as_default")]
    pub is_rest: bool,
    #[serde(flatten)]
    pub(super) other: Map<String, Value>,
}

#[derive(Deserialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum TabEdit {
    AddSection { placement: Option<TabPlacement> },
    InsertSection { placement: TabPlacement, source: TabSection },
    SetVisibility { visible: bool },
    DuplicateSection { section: usize },
    ImportAscii { section: usize, text: String },
    ImportFragment { section: usize, text: String },
    ConfigureSection {
        section: usize,
        title: String,
        placement: TabPlacement,
        time_signature: Option<String>,
        show_rhythm_stems: Option<bool>,
        open_string_midi: Option<[u8; 6]>,
    },
    RemoveSection {
        section: usize,
    },
    AddBar {
        section: usize,
    },
    InsertBar {
        section: usize,
        after_bar: usize,
    },
    DuplicateBar {
        section: usize,
        bar: usize,
    },
    DuplicateBarBlock {
        section: usize,
        start_bar: usize,
        end_bar: usize,
        after_bar: usize,
    },
    PasteBar {
        section: usize,
        bar: usize,
        source: TabBar,
    },
    ClearBar {
        section: usize,
        bar: usize,
    },
    RemoveBar {
        section: usize,
        bar: usize,
    },
    ConfigureBar {
        section: usize,
        bar: usize,
        settings: TabBarSettings,
    },
    ApplyBarPattern {
        section: usize,
        bar: usize,
        pattern: TabBarPattern,
    },
    ResizeGrid {
        section: usize,
        bar: Option<usize>,
        columns: i32,
    },
    ShiftSlot {
        section: usize,
        bar: usize,
        column: i32,
        insert: bool,
    },
    SetChordMark {
        section: usize,
        bar: usize,
        column: i32,
        text: String,
    },
    SetFret {
        section: usize,
        bar: usize,
        column: i32,
        string_index: i32,
        fret: String,
    },
    MoveFret {
        section: usize,
        bar: usize,
        column: i32,
        string_index: i32,
        target_string: i32,
    },
    SetRhythm {
        section: usize,
        bar: usize,
        column: i32,
        duration: i32,
        dotted: bool,
        rest: bool,
        expression: Option<TabColumnExpression>,
    },
    ToggleColumnMark {
        section: usize,
        bar: usize,
        column: i32,
        mark: TabColumnMark,
    },
    SetArticulation {
        section: usize,
        bar: usize,
        column: i32,
        string_index: i32,
        technique: Option<i32>,
        link: Option<i32>,
        grace: Option<TabGraceEdit>,
    },
    SetConnectedFret {
        section: usize,
        bar: usize,
        column: i32,
        string_index: i32,
        fret: u8,
        grace: Option<TabGraceEdit>,
    },
    CycleNoteTechnique {
        section: usize,
        bar: usize,
        column: i32,
        string_index: i32,
        shortcut: TabTechniqueShortcut,
    },
}

#[derive(Deserialize)]
pub struct TabGraceEdit {
    fret: String,
    link: i32,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TabColumnExpression {
    tuplet: u8,
    strum: u8,
    accent: bool,
    palm_mute: bool,
    let_ring: bool,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum TabColumnMark {
    Dotted,
    Accent,
    PalmMute,
    LetRing,
    Rest,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum TabBarPattern {
    Strum44,
    Arpeggio44,
    Arpeggio34,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TabBarSettings {
    marker: String,
    time_signature: String,
    repeat_start: bool,
    repeat_end: bool,
    repeat_count: i32,
    alternate_ending: i32,
    #[serde(default)]
    preserve_imported_ending: bool,
}

#[derive(Deserialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum TabPlacement {
    Intro,
    Interlude { after_line: usize },
    Outro,
}

impl TabPlacement {
    fn location(self, line_count: usize) -> Result<(&'static str, &'static str, i64), &'static str> {
        match self {
            Self::Intro => Ok(("Intro", "前奏", -1)),
            Self::Interlude { after_line } if after_line < line_count => Ok(("Interlude", "间奏", after_line as i64)),
            Self::Interlude { .. } => Err("请选择间奏前的歌词行。"),
            Self::Outro => Ok(("Outro", "尾奏", line_count as i64 - 1)),
        }
    }
}

impl Score {
    fn move_tab_fret(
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

    fn tab_bar_at(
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

impl TabSection {
    fn shift_slot(&mut self, bar: usize, column: i32, insert: bool) -> Result<(), &'static str> {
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

    fn columns_for(&self, bar: &TabBar) -> i32 {
        if bar.column_count > 0 {
            bar.column_count.min(MAX_COLUMNS)
        } else if self.columns_per_bar > 0 {
            self.columns_per_bar.clamp(4, MAX_COLUMNS)
        } else {
            8
        }
    }

    fn blank_bar(&self) -> TabBar {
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

fn parse_meter(raw: &str) -> Result<Option<String>, &'static str> {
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
    fn column_meta_mut(&mut self, column: i32) -> &mut TabColumnMeta {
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

    fn paste_from(&mut self, source: Self) -> Result<(), &'static str> {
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

    fn configure(&mut self, settings: TabBarSettings) -> Result<(), &'static str> {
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

    fn set_fret(&mut self, column: i32, string_index: i32, fret: &str) -> Result<(), &'static str> {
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
