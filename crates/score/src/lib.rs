use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use std::io::{self, Read, Seek, SeekFrom};
use zip::ZipArchive;

mod arrangement;
mod chord_edit;
mod chord_transpose;
mod chord_voicing;
mod lyric_edit;
mod lyric_import;
mod pack_export;
mod tab;
mod theory_chords;
pub use arrangement::ArrangementSource;
pub use chord_edit::ChordEdit;
pub use chord_transpose::Transpose;
pub use lyric_edit::LyricStructureEdit;
pub use lyric_import::MAX_LYRIC_BYTES;
pub use tab::{
    TabEdit, TabPitchEffect, TabPlaybackLink, TabPlaybackNote, TabPlaybackStep, TabSection,
    TabStrike,
};
pub use theory_chords::{chord_fingerings, identify_chord};

const MAX_PACK_BYTES: u64 = 64 * 1024 * 1024;
const MAX_PACK_ENTRIES: usize = 32;

#[derive(Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "PascalCase")]
pub struct Score {
    pub title: String,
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

impl Score {
    pub(crate) fn capo_fret(&self) -> u8 {
        self.other
            .get("Capo")
            .and_then(Value::as_str)
            .unwrap_or_default()
            .trim_start_matches(|c: char| !c.is_ascii_digit())
            .split(|c: char| !c.is_ascii_digit())
            .next()
            .and_then(|digits| digits.parse::<u8>().ok())
            .unwrap_or(0)
            .min(12)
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

    pub fn set_id(&mut self, id: &str) {
        self.other.insert("Id".into(), Value::String(id.into()));
    }
}

#[derive(Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "PascalCase")]
pub struct LyricLine {
    pub text: String,
    pub alt_lyrics: Vec<String>,
    pub chords: Vec<ChordPlacement>,
    #[serde(flatten)]
    other: Map<String, Value>,
}

#[derive(Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "PascalCase")]
pub struct ChordPlacement {
    pub name: String,
    pub position: i32,
    pub before_char: bool,
    pub shape_id: String,
    #[serde(flatten)]
    other: Map<String, Value>,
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

#[derive(Debug, Default, Serialize, Deserialize)]
#[serde(default, rename_all = "PascalCase")]
pub struct BackingMetadata {
    pub schema_version: i32,
    pub title: String,
    pub audio_entry: String,
    pub original_file_name: String,
    pub base_bpm: i32,
    pub sync_offset_sec: f64,
    pub loop_a_sec: Option<f64>,
    pub loop_b_sec: Option<f64>,
    pub detected_key: String,
    pub user_key: String,
    pub is_minor: bool,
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
        let score = decode_json(&score_bytes)?;
        let backing: Option<BackingMetadata> = read_entry("backing.json")?
            .map(|bytes| decode_json(&bytes))
            .transpose()?
            .flatten();
        let mut audio = None;
        if let Some(metadata) = &backing {
            let name = normalized_entry(&metadata.audio_entry);
            if name.contains("..") {
                return Err(invalid("invalid backing audio path"));
            }
            if !name.trim().is_empty() {
                audio = read_entry(&name)?.filter(|bytes| !bytes.is_empty());
            }
        }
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

fn normalized_entry(name: &str) -> String {
    name.replace('\\', "/").trim_start_matches('/').to_owned()
}

fn invalid(error: impl std::fmt::Display) -> io::Error {
    io::Error::new(io::ErrorKind::InvalidData, error.to_string())
}
