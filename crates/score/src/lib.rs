use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use std::io::{self, Read, Seek, SeekFrom};
use zip::ZipArchive;

mod arrangement;
mod chord_edit;
mod chord_transpose;
mod chord_voicing;
pub use chord_voicing::{
    ChordVoicing, chord_audition_step, saved_chord_fingering, score_chord_voicings,
};
mod lyric_edit;
mod lyric_import;
mod pack_export;
mod legacy_share;
mod tab;
mod theory_chords;
pub use arrangement::ArrangementSource;
pub use chord_edit::{ChordEdit, CustomPaletteChord};
pub use chord_transpose::Transpose;
pub use lyric_edit::{LyricStructureEdit, PartSource, align_alternate_lyric};
pub use lyric_import::MAX_LYRIC_BYTES;
pub use legacy_share::{decode_legacy_share_v1, decode_legacy_share_v2};
pub use tab::{
    TabArticulation, TabEdit, TabPitchEffect, TabPlaybackLink, TabPlaybackNote, TabPlaybackStep,
    TabSection, TabStrike, TabStrumKind,
};
pub use theory_chords::{chord_fingerings, identify_chord};

const MAX_PACK_BYTES: u64 = 64 * 1024 * 1024;
const MAX_PACK_ENTRIES: usize = 32;

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "PascalCase")]
pub struct Score {
    #[serde(deserialize_with = "tab::null_as_default")]
    pub title: String,
    #[serde(deserialize_with = "tab::null_as_default")]
    pub lines: Vec<LyricLine>,
    #[serde(alias = "originalKey", deserialize_with = "tab::null_as_default")]
    pub original_key: String,
    #[serde(alias = "selectedKey", deserialize_with = "tab::null_as_default")]
    pub selected_key: String,
    #[serde(alias = "tabSections", deserialize_with = "tab::null_as_default")]
    pub tab_sections: Vec<TabSection>,
    #[serde(flatten)]
    other: Map<String, Value>,
}

#[derive(Deserialize)]
pub struct ScoreDetails {
    pub title: String,
    pub artist: String,
    pub category: String,
}

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum ScoreHeaderEdit {
    OriginalKey { value: String },
    SelectedKey { value: String },
    Capo { fret: u8 },
    Bpm { value: u16 },
}

impl Score {
    pub fn set_column_mode(&mut self, mode: u8) -> Result<(), &'static str> {
        if mode > 2 {
            return Err("排版模式无效。");
        }
        self.other.insert("ColumnMode".into(), mode.into());
        Ok(())
    }

    pub fn edit_header(&mut self, edit: ScoreHeaderEdit) -> Result<(), &'static str> {
        self.edit_header_changed(edit).map(|_| ())
    }

    /// Compare only the normalized field being written, including missing vs empty.
    pub fn edit_header_changed(&mut self, edit: ScoreHeaderEdit) -> Result<bool, &'static str> {
        let normalize_key = |value: &str| {
            if value.trim().is_empty() {
                Ok(String::new())
            } else {
                chord_transpose::normalized_key(value).ok_or("调号无效。")
            }
        };
        let changed = match edit {
            ScoreHeaderEdit::OriginalKey { value } => {
                let key = normalize_key(&value)?;
                let changed = self.original_key != key;
                self.original_key = key;
                changed
            }
            ScoreHeaderEdit::SelectedKey { value } => {
                let key = normalize_key(&value)?;
                let changed = self.selected_key != key;
                self.selected_key = key;
                changed
            }
            ScoreHeaderEdit::Capo { fret } => {
                if fret > 12 {
                    return Err("变调夹须在 0–12 品。");
                }
                let value = if fret == 0 {
                    String::new()
                } else {
                    fret.to_string()
                };
                self.other.insert("Capo".into(), value.clone().into()) != Some(value.into())
            }
            ScoreHeaderEdit::Bpm { value } => {
                if value != 0 && !(30..=240).contains(&value) {
                    return Err("BPM 须在 30–240。");
                }
                self.other.insert("Bpm".into(), value.into()) != Some(value.into())
            }
        };
        Ok(changed)
    }

    pub fn bpm(&self) -> Option<i32> {
        let parsed = match self.other.get("Bpm")? {
            Value::Number(number) => number.as_i64().or_else(|| {
                let float = number.as_f64()?;
                (float.is_finite() && float.fract() == 0.0).then_some(float as i64)
            }),
            Value::String(text) => text.trim().parse::<i64>().ok(),
            _ => None,
        }?;
        (24..=240).contains(&parsed).then_some(parsed as i32)
    }

    pub fn set_chord_presentation(
        &mut self,
        mode: &str,
        overview: bool,
    ) -> Result<(), &'static str> {
        if !matches!(mode, "name" | "diagram" | "first-diagram" | "degree") {
            return Err("和弦显示模式无效。");
        }
        self.other.insert("ChordDisplayMode".into(), mode.into());
        self.other.insert("ShowChordGuide".into(), overview.into());
        Ok(())
    }

    pub fn apply_capo_recommendation(
        &mut self,
        to_key: String,
        capo: u8,
    ) -> Result<(), &'static str> {
        if capo > 12 {
            return Err("变调夹须在 0–12 品。");
        }
        let from_key = if !self.selected_key.trim().is_empty() {
            self.selected_key.clone()
        } else if !self.original_key.trim().is_empty() {
            self.original_key.clone()
        } else {
            "C".into()
        };
        self.transpose(Transpose::Keys { from_key, to_key })?;
        self.other.insert(
            "Capo".into(),
            if capo == 0 {
                String::new()
            } else {
                capo.to_string()
            }
            .into(),
        );
        Ok(())
    }

    pub(crate) fn capo_fret(&self) -> u8 {
        match self.other.get("Capo") {
            Some(Value::String(text)) => parse_capo(text),
            Some(Value::Number(number)) => number
                .as_u64()
                .map_or(0, |fret| fret.min(12) as u8),
            _ => 0,
        }
    }

    pub fn append_score_content(
        &mut self,
        mut incoming: Self,
        preserve_intro: bool,
    ) -> Result<(), &'static str> {
        if incoming.lines.is_empty() && incoming.tab_sections.is_empty() {
            return Err("识谱结果没有可追加的内容。");
        }
        let line_count = self.lines.len();
        let incoming_line_count = incoming.lines.len();
        if !incoming.tab_sections.is_empty() {
            self.other.insert("ShowTabSections".into(), true.into());
        }
        for section in &mut incoming.tab_sections {
            section.place_appended(line_count, incoming_line_count, preserve_intro);
        }
        incoming.pin_appended_chord_fingerings();
        self.lines.append(&mut incoming.lines);
        self.tab_sections.append(&mut incoming.tab_sections);
        Ok(())
    }

    pub fn set_favorite(&mut self, favorite: bool) {
        self.other.insert("Favorite".into(), favorite.into());
    }

    pub fn new_lyric_score() -> Self {
        Self {
            title: "未命名歌曲".into(),
            lines: vec![LyricLine::default()],
            ..Self::default()
        }
    }

    pub fn edit_details(&mut self, details: ScoreDetails) -> Result<(), &'static str> {
        let [title, artist, category] =
            [&details.title, &details.artist, &details.category].map(|field| field.trim());
        if title.is_empty() {
            return Err("请输入歌名。");
        }
        if [title, artist, category]
            .iter()
            .any(|field| field.chars().any(char::is_control))
        {
            return Err("曲谱信息必须为单行文字。");
        }
        self.title = title.into();
        for (key, value) in [("Artist", artist), ("Category", category)] {
            if value.is_empty() {
                self.other.remove(key);
            } else {
                self.other.insert(key.into(), value.into());
            }
        }
        Ok(())
    }

    pub fn artist(&self) -> &str {
        self.other
            .get("Artist")
            .and_then(Value::as_str)
            .unwrap_or_default()
    }

    pub fn category(&self) -> &str {
        self.other
            .get("Category")
            .and_then(Value::as_str)
            .unwrap_or("未分类")
    }

    pub fn set_category(&mut self, category: &str) -> Result<(), &'static str> {
        let category = category.trim();
        if category.is_empty() || category.chars().any(char::is_control) {
            return Err("请输入单行分类名称。");
        }
        self.other.insert("Category".into(), category.into());
        Ok(())
    }

    pub fn set_id(&mut self, id: &str) {
        self.other.insert("Id".into(), Value::String(id.into()));
    }
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "PascalCase")]
pub struct LyricLine {
    #[serde(deserialize_with = "tab::null_as_default")]
    pub text: String,
    #[serde(deserialize_with = "tab::null_as_default")]
    pub alt_lyrics: Vec<String>,
    #[serde(deserialize_with = "tab::null_as_default")]
    pub chords: Vec<ChordPlacement>,
    #[serde(flatten)]
    other: Map<String, Value>,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "PascalCase")]
pub struct ChordPlacement {
    #[serde(deserialize_with = "tab::null_as_default")]
    pub name: String,
    pub position: i32,
    #[serde(deserialize_with = "tab::null_as_default")]
    pub before_char: bool,
    #[serde(deserialize_with = "tab::null_as_default")]
    pub shape_id: String,
    #[serde(flatten)]
    other: Map<String, Value>,
}

fn parse_chinese_capo(text: &str) -> Option<u8> {
    let cleaned = text.trim().trim_end_matches('品').trim();
    match cleaned {
        "零" | "〇" | "不夹" | "免夹" | "无" => Some(0),
        "一" => Some(1),
        "二" | "两" => Some(2),
        "三" => Some(3),
        "四" => Some(4),
        "五" => Some(5),
        "六" => Some(6),
        "七" => Some(7),
        "八" => Some(8),
        "九" => Some(9),
        "十" => Some(10),
        "十一" => Some(11),
        "十二" => Some(12),
        _ => None,
    }
}

pub(crate) fn parse_capo(capo: &str) -> u8 {
    if let Some(fret) = capo
        .trim_start_matches(|c: char| !c.is_ascii_digit())
        .split(|c: char| !c.is_ascii_digit())
        .next()
        .and_then(|digits| digits.parse::<u8>().ok())
    {
        return fret.min(12);
    }
    parse_chinese_capo(capo).unwrap_or(0)
}

impl LyricLine {
    fn is_chord_position(&self, position: i32) -> bool {
        let mut offset = 0;
        position == 0
            || self.text.chars().any(|character| {
                offset += character.len_utf16() as i32;
                offset == position
            })
    }

    /// Positions in legacy scores are UTF-16 code-unit offsets, including at the end of a line.
    pub fn move_chord(&mut self, index: usize, position: i32, before_char: bool) -> bool {
        if !self.is_chord_position(position) {
            return false;
        }
        let Some(chord) = self.chords.get_mut(index) else {
            return false;
        };
        chord.position = position;
        chord.before_char = before_char;
        true
    }
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "PascalCase")]
pub struct BackingMetadata {
    pub schema_version: i32,
    #[serde(deserialize_with = "tab::null_as_default")]
    pub title: String,
    #[serde(deserialize_with = "tab::null_as_default")]
    pub audio_entry: String,
    #[serde(deserialize_with = "tab::null_as_default")]
    pub original_file_name: String,
    pub base_bpm: i32,
    pub sync_offset_sec: f64,
    pub loop_a_sec: Option<f64>,
    pub loop_b_sec: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub speed_ratio: Option<f64>,
    #[serde(deserialize_with = "tab::null_as_default")]
    pub detected_key: String,
    #[serde(deserialize_with = "tab::null_as_default")]
    pub user_key: String,
    #[serde(deserialize_with = "tab::null_as_default")]
    pub is_minor: bool,
    #[serde(flatten)]
    pub other: Map<String, Value>,
}

#[derive(Debug)]
pub struct PracticePack {
    pub score: Score,
    pub backing: Option<BackingMetadata>,
    pub audio: Option<Vec<u8>>,
}

impl PracticePack {
    pub fn read(mut source: impl Read + Seek) -> io::Result<Self> {
        let size = source.seek(SeekFrom::End(0))?;
        if size == 0 || size > MAX_PACK_BYTES {
            return Err(invalid("invalid practice pack size"));
        }
        source.rewind()?;
        let mut archive = ZipArchive::new(source).map_err(invalid)?;
        if archive.is_empty() || archive.len() > MAX_PACK_ENTRIES {
            return Err(invalid("invalid practice pack entry count"));
        }

        let mut total_size = 0u64;
        let mut names = Vec::with_capacity(archive.len());
        for index in 0..archive.len() {
            let entry = archive.by_index_raw(index).map_err(invalid)?;
            total_size = total_size.saturating_add(entry.size());
            if total_size > MAX_PACK_BYTES {
                return Err(invalid("practice pack exceeds expanded size limit"));
            }
            names.push(normalized_entry(&entry.name().map_err(invalid)?));
        }

        let mut read_entry = |name: &str| -> io::Result<Option<Vec<u8>>> {
            let Some(index) = names
                .iter()
                .position(|candidate| candidate.eq_ignore_ascii_case(name))
            else {
                return Ok(None);
            };
            let entry = archive.by_index(index).map_err(invalid)?;
            let declared_size = entry.size();
            let mut bytes = Vec::new();
            entry.take(declared_size + 1).read_to_end(&mut bytes)?;
            if bytes.len() as u64 != declared_size {
                return Err(invalid(
                    "practice pack entry does not match its declared size",
                ));
            }
            Ok(Some(bytes))
        };
        let score_bytes =
            read_entry("song.xianpu.json")?.ok_or_else(|| invalid("missing song.xianpu.json"))?;
        let score = decode_score_file(&score_bytes)?;
        let backing = read_entry("backing.json")?
            .map(|bytes| decode_json::<Option<BackingMetadata>>(&bytes))
            .transpose()?
            .flatten()
            .filter(|metadata| !metadata.audio_entry.trim().is_empty());
        let audio = backing.as_ref().map(|metadata| {
            let name = normalized_entry(&metadata.audio_entry);
            if name.contains("..") {
                return Err(invalid("伴奏练琴包内包含非法的音频路径。"));
            }
            read_entry(&name)?.filter(|bytes| !bytes.is_empty()).ok_or_else(|| {
                invalid("练琴包声明了伴奏，但音频缺失或为空。请选择完整练琴包，或单独导入 .xianpu.json 曲谱。")
            })
        }).transpose()?;
        Ok(Self {
            score,
            backing,
            audio,
        })
    }
}

pub fn decode_json<T: serde::de::DeserializeOwned>(bytes: &[u8]) -> io::Result<T> {
    let bytes = bytes.strip_prefix(&[0xEF, 0xBB, 0xBF]).unwrap_or(bytes);
    serde_json::from_slice(bytes).map_err(invalid)
}

pub fn decode_score_file(bytes: &[u8]) -> io::Result<Score> {
    let document: Value = decode_json(bytes)
        .map_err(|error| invalid(format!("JSON 格式有误，请检查文件是否完整：{error}")))?;
    let not_score = || invalid("这不是弦笺单曲谱 JSON。请选择弦笺导出的 .xianpu.json 文件。");
    let object = document.as_object().ok_or_else(not_score)?;
    if object.contains_key("Songs") || object.contains_key("songs") {
        return Err(invalid("这是旧版整库备份，请从「导入旧版曲库」打开。"));
    }

    // The model's defaults and flattened extension map are important for old saved
    // scores, but are not enough to identify a new external file as a score.
    // Explicit empty collections are valid, including for a new blank score.
    let native_collection = |value: Option<&Value>, fields: &[&str]| {
        value.and_then(Value::as_array).is_some_and(|items| {
            items.is_empty() || items.iter().any(|item| {
                item.as_object().is_some_and(|item| {
                    fields.iter().any(|field| item.contains_key(*field))
                })
            })
        })
    };
    let native_lyrics = native_collection(object.get("Lines"), &["Text", "AltLyrics", "Chords", "PartTitle", "IsReferenceLine"]);
    let native_tab = native_collection(object.get("TabSections").or_else(|| object.get("tabSections")), &["Bars", "bars"]);
    if native_lyrics || native_tab {
        return serde_json::from_value(document)
            .map_err(|error| invalid(format!("弦笺曲谱字段有误：{error}")));
    }

    let ai_draft = object.iter().any(|(key, value)| {
        if key.eq_ignore_ascii_case("mode") {
            return value.as_str().is_some_and(|mode| {
                ["vocal", "fingerstyle", "electric_tab", "electric_solo"]
                    .iter().any(|known| mode.trim().eq_ignore_ascii_case(known))
            });
        }
        let child = if key.eq_ignore_ascii_case("parts") {
            "lines"
        } else if key.eq_ignore_ascii_case("tabs") || key.eq_ignore_ascii_case("sections") {
            "bars"
        } else {
            return false;
        };
        value.as_array().is_some_and(|items| items.iter().any(|item| {
            item.as_object().is_some_and(|item| item.keys().any(|key| key.eq_ignore_ascii_case(child)))
        }))
    });
    if ai_draft {
        return Err(invalid("这是 AI 识谱结果。请打开「AI 识谱与编排」，将 JSON 粘贴到识谱导入框。"));
    }
    if object.get("Bars").or_else(|| object.get("bars")).is_some_and(Value::is_array) {
        return Err(invalid("这是六线谱片段，请从「六线谱编辑器 → 导入/导出 → 导入六线谱片段」打开。"));
    }
    Err(not_score())
}

fn normalized_entry(name: &str) -> String {
    name.replace('\\', "/").trim_start_matches('/').to_owned()
}

fn invalid(error: impl std::fmt::Display) -> io::Error {
    io::Error::new(io::ErrorKind::InvalidData, error.to_string())
}
