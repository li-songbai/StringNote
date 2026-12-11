use crate::Score;
use serde::{Deserialize, Deserializer, Serialize};
use serde_json::{Map, Value};
use uuid::Uuid;

mod expression;
mod playback;
pub use expression::{TabPitchEffect, TabStrike};
pub use playback::{TabPlaybackLink, TabPlaybackNote, TabPlaybackStep};

const MAX_COLUMNS: i32 = 64;

pub(crate) fn null_as_default<'de, D: Deserializer<'de>, T: Deserialize<'de> + Default>(
    source: D,
) -> Result<T, D::Error> {
    Ok(Option::deserialize(source)?.unwrap_or_default())
}

#[derive(Debug, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "PascalCase")]
pub struct TabSection {
    #[serde(alias = "bars", deserialize_with = "null_as_default")]
    pub bars: Vec<TabBar>,
    #[serde(alias = "columnsPerBar")]
    pub columns_per_bar: i32,
    #[serde(flatten)]
    other: Map<String, Value>,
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
            let anchor = if index < 0 {
                line_offset as i64 - 1
            } else {
                (line_offset + (index as usize).min(incoming_lines)) as i64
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
        } else {
            remap(index.min((old_len - 1) as u64) as usize) as i64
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
    other: Map<String, Value>,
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
    other: Map<String, Value>,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "PascalCase")]
pub struct TabColumnMeta {
    #[serde(alias = "column")]
    pub column: i32,
    #[serde(alias = "isRest")]
    pub is_rest: bool,
    #[serde(flatten)]
    other: Map<String, Value>,
}

#[derive(Deserialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum TabEdit {
    AddSection,
    ConfigureSection {
        section: usize,
        title: String,
        placement: TabPlacement,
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
    RemoveBar {
        section: usize,
        bar: usize,
    },
    ConfigureBar {
        section: usize,
        bar: usize,
        settings: TabBarSettings,
    },
    SetFret {
        section: usize,
        bar: usize,
        column: i32,
        string_index: i32,
        fret: String,
    },
    SetRhythm {
        section: usize,
        bar: usize,
        column: i32,
        duration: i32,
        dotted: bool,
        rest: bool,
    },
    SetArticulation {
        section: usize,
        bar: usize,
        column: i32,
        string_index: i32,
        technique: Option<i32>,
        link: Option<i32>,
    },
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

impl Score {
    pub fn edit_tab(&mut self, edit: TabEdit) -> Result<(), &'static str> {
        match edit {
            TabEdit::AddSection => {
                let mut section = TabSection::default();
                section
                    .other
                    .insert("Id".into(), Uuid::new_v4().simple().to_string().into());
                section.other.insert("Kind".into(), "Outro".into());
                section.other.insert("Title".into(), "尾奏".into());
                section.other.insert("TimeSignature".into(), "4/4".into());
                section.other.insert(
                    "InsertAfterLineIndex".into(),
                    (self.lines.len() as i64 - 1).into(),
                );
                section.bars.push(TabBar::default());
                self.tab_sections.push(section);
                self.other.insert("ShowTabSections".into(), true.into());
            }
            TabEdit::ConfigureSection {
                section,
                title,
                placement,
            } => {
                let title = title.trim();
                if title.chars().any(char::is_control) {
                    return Err("谱段名称必须为单行文字。");
                }
                let (kind, anchor) = match placement {
                    TabPlacement::Intro => ("Intro", -1),
                    TabPlacement::Interlude { after_line } if after_line < self.lines.len() => {
                        ("Interlude", after_line as i64)
                    }
                    TabPlacement::Interlude { .. } => return Err("请选择间奏前的歌词行。"),
                    TabPlacement::Outro => ("Outro", self.lines.len() as i64 - 1),
                };
                let track = self
                    .tab_sections
                    .get_mut(section)
                    .ok_or("六线谱段不存在。")?;
                track.other.insert("Kind".into(), kind.into());
                track.other.insert("Title".into(), title.into());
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
                let bar = self
                    .tab_sections
                    .get_mut(section)
                    .ok_or("六线谱段不存在。")?
                    .bars
                    .get_mut(bar)
                    .ok_or("小节不存在。")?;
                bar.configure(settings)?;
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
            } => {
                if !matches!(duration, 0 | 1 | 2 | 4 | 8 | 16 | 32 | 64) {
                    return Err("请选择有效的音符时值。");
                }
                let bar = self.tab_bar_at(section, bar, column)?;
                let index = bar
                    .column_metas
                    .iter()
                    .rposition(|meta| meta.column == column);
                let meta = match index {
                    Some(index) => &mut bar.column_metas[index],
                    None => {
                        bar.column_metas.push(TabColumnMeta {
                            column,
                            ..TabColumnMeta::default()
                        });
                        bar.column_metas.last_mut().unwrap()
                    }
                };
                meta.is_rest = rest;
                meta.other.insert("Duration".into(), duration.into());
                meta.other.insert("Dotted".into(), dotted.into());
                if rest {
                    bar.notes.retain(|note| note.column != column);
                }
            }
            TabEdit::SetArticulation {
                section,
                bar,
                column,
                string_index,
                technique,
                link,
            } => {
                if !(0..6).contains(&string_index)
                    || technique.is_some_and(|value| !(0..=16).contains(&value))
                    || link.is_some_and(|value| !(0..=4).contains(&value))
                {
                    return Err("六线谱演奏标记无效。");
                }
                let bar = self.tab_bar_at(section, bar, column)?;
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
                if let Some(technique) = technique {
                    note.other.insert("Technique".into(), technique.into());
                }
                if let Some(link) = link {
                    note.other.insert("LinkToNext".into(), link.into());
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
        let default = if section.columns_per_bar > 0 {
            section.columns_per_bar.clamp(4, MAX_COLUMNS)
        } else {
            8
        };
        let bar = section.bars.get_mut(bar).ok_or("小节不存在。")?;
        let columns = if bar.column_count > 0 {
            bar.column_count.min(MAX_COLUMNS)
        } else {
            default
        };
        if !(0..columns).contains(&column) {
            return Err("六线谱字位无效。");
        }
        Ok(bar)
    }
}

impl TabSection {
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

impl TabBar {
    fn configure(&mut self, settings: TabBarSettings) -> Result<(), &'static str> {
        let marker = settings.marker.trim();
        if marker.chars().any(char::is_control) {
            return Err("小节标记必须为单行文字。");
        }
        let meter = settings.time_signature.trim();
        let meter = if meter.is_empty() {
            Value::Null
        } else {
            let (beats, unit) = meter.split_once('/').ok_or("拍号格式为 4/4 或 6/8。")?;
            let beats = beats
                .trim()
                .parse::<u8>()
                .ok()
                .filter(|value| (1..=64).contains(value));
            let unit = unit
                .trim()
                .parse::<u8>()
                .ok()
                .filter(|value| matches!(value, 1 | 2 | 4 | 8 | 16 | 32 | 64));
            let (Some(beats), Some(unit)) = (beats, unit) else {
                return Err("拍号无效。");
            };
            format!("{beats}/{unit}").into()
        };
        if !(2..=16).contains(&settings.repeat_count)
            || !(0..=2).contains(&settings.alternate_ending)
        {
            return Err("反复次数或房号无效。");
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
