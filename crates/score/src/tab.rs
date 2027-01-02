use serde::{Deserialize, Deserializer, Serialize};
use serde_json::{Map, Value};

mod ascii;
mod block;
mod edit;
mod expression;
mod playback;
mod validate;
pub use expression::{TabArticulation, TabPitchEffect, TabStrike, TabStrumKind, TabTechniqueShortcut};
pub use playback::{TabPlaybackLink, TabPlaybackNote, TabPlaybackStep};

pub(super) const MAX_COLUMNS: i32 = 64;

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

    pub(super) fn open_string_midi(&self) -> [u8; 6] {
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
    pub(super) fn location(self, line_count: usize) -> Result<(&'static str, &'static str, i64), &'static str> {
        match self {
            Self::Intro => Ok(("Intro", "前奏", -1)),
            Self::Interlude { after_line } if after_line < line_count => Ok(("Interlude", "间奏", after_line as i64)),
            Self::Interlude { .. } => Err("请选择间奏前的歌词行。"),
            Self::Outro => Ok(("Outro", "尾奏", line_count as i64 - 1)),
        }
    }
}
