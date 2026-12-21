use crate::{LyricLine, Score, invalid};
use encoding_rs::{Encoding, GB18030, UTF_8};
use regex::Regex;
use std::{io, sync::LazyLock};

pub const MAX_LYRIC_BYTES: usize = 2 * 1024 * 1024;

static TIMESTAMP: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"\[([0-9]{1,2}):([0-9]{2})(?:[.:]([0-9]{1,3}))?\]").unwrap());
static WORD_SYNC: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"<[0-9]{1,2}:[0-9]{2}(?:[.:][0-9]{1,3})?>").unwrap());
static TAG: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(?i)^\[(ti|ar|al|by|re|ve|offset):([^\]]*)\]$").unwrap());
static CREDIT: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(
    r"(?i)^(作词|作曲|编曲|制作人?|词|曲|演唱|原唱|混音|母带|录音|吉他|贝斯|鼓|弦乐|和声|统筹|出品|发行|监制|OP|SP|联合出品)\s*[:：]"
).unwrap()
});
static SECTION: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(
    r"(?i)^(?:主歌|副歌|预副歌|导歌|桥段|尾声|尾奏|前奏|引子|间奏|过渡|段落|重复|Part|Verse|Chorus|Pre-?Chorus|Bridge|Outro|Intro|Hook|Refrain|[A-Za-z]段)(?:[\s\-_#]*[0-9A-Za-z一二三四五六七八九十]+)?(?:\s*[（(].*?[)）])?$"
).unwrap()
});
static MUSICAL_META: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(
    r"(?i)(原调|选调)\s*[:：=]?\s*(?:[1-7]\s*[=＝]?\s*)?([A-G][#b♯♭]?m?)|(?:Capo|变调夹)\s*[:：=]?\s*([0-9一二两三四五六七八九十]+\s*品|[0-9]{1,2}|不夹|免夹|无)"
).unwrap()
});

struct Row {
    line: LyricLine,
    time: i64,
    blank_before: bool,
}

impl Score {
    pub fn import_lyrics(bytes: &[u8], title: &str) -> io::Result<Self> {
        if bytes.len() > MAX_LYRIC_BYTES {
            return Err(invalid("歌词文件超过 2 MiB。"));
        }
        let (encoding, skip) = Encoding::for_bom(bytes).unwrap_or((UTF_8, 0));
        let payload = &bytes[skip..];
        let text = encoding
            .decode_without_bom_handling_and_without_replacement(payload)
            .or_else(|| {
                (skip == 0)
                    .then(|| GB18030.decode_without_bom_handling_and_without_replacement(payload))
                    .flatten()
            })
            .ok_or_else(|| invalid("无法识别歌词文件编码。"))?;
        if text
            .chars()
            .any(|c| c.is_control() && !matches!(c, '\t' | '\r' | '\n'))
        {
            return Err(invalid("歌词文件包含二进制数据。"));
        }

        let mut score = Self {
            title: title.trim().into(),
            ..Self::default()
        };
        let mut rows = Vec::new();
        let mut timestamps = Vec::new();
        let mut last_time = None;
        let mut section = None;
        let mut blank = false;
        let text = text.replace("\r\n", "\n");
        for raw in text.split_terminator(['\r', '\n']) {
            let raw = raw.trim();
            if raw.is_empty() {
                blank = !rows.is_empty();
                continue;
            }
            if let Some(tag) = TAG.captures(raw) {
                let value = tag[2].trim();
                if !value.is_empty() {
                    match tag[1].to_ascii_lowercase().as_str() {
                        "ti" => score.title = value.into(),
                        "ar" => {
                            score.other.insert("Artist".into(), value.into());
                        }
                        _ => {}
                    }
                }
                continue;
            }

            timestamps.clear();
            let mut end = 0;
            for stamp in TIMESTAMP.captures_iter(raw) {
                let span = stamp.get(0).unwrap();
                if span.start() != end {
                    break;
                }
                end = span.end();
                let minutes = stamp[1].parse::<i64>().unwrap();
                let seconds = stamp[2].parse::<i64>().unwrap();
                let fraction = stamp.get(3).map_or(0, |digits| {
                    digits.as_str().parse::<i64>().unwrap() * 10_i64.pow(3 - digits.len() as u32)
                });
                timestamps.push((minutes * 60_000 + seconds * 1000 + fraction) * 10);
            }
            let cleaned = TIMESTAMP.replace_all(&raw[end..], "");
            let cleaned = WORD_SYNC.replace_all(&cleaned, "");
            let lyric = cleaned.trim();
            if let Some(title) = section_name(lyric) {
                section = Some(title.to_owned());
                blank = false;
                continue;
            }
            if lyric.is_empty() || (end == 0 && lyric.starts_with('[') && lyric.ends_with(']')) {
                continue;
            }
            if musical_metadata(&mut score, lyric) || CREDIT.is_match(lyric) {
                continue;
            }

            if timestamps.is_empty() {
                timestamps.push(last_time.map_or(-10, |time| time + 1));
            } else {
                last_time = timestamps.last().copied();
            }
            for time in timestamps.drain(..) {
                let mut line = LyricLine {
                    text: lyric.into(),
                    ..LyricLine::default()
                };
                if let Some(title) = section.take() {
                    line.other.insert("PartTitle".into(), title.into());
                }
                rows.push(Row {
                    line,
                    time,
                    blank_before: std::mem::take(&mut blank),
                });
            }
        }
        if rows.is_empty() {
            return Err(invalid("文件中没有可导入的歌词。"));
        }
        if score.title.is_empty() {
            score.title = "未命名歌曲".into();
        }
        if score.selected_key.is_empty() {
            score.selected_key = score.original_key.clone();
        }
        score.lines = group_rows(rows, last_time.is_some());
        Ok(score)
    }
}

fn section_name(line: &str) -> Option<&str> {
    let custom = line
        .strip_prefix("---")
        .and_then(|line| line.strip_suffix("---"));
    if let Some(name) = custom {
        let name = name.trim_matches(['-', ' ', '\t']);
        return (1..=32)
            .contains(&name.encode_utf16().count())
            .then_some(name);
    }
    let name = line
        .strip_prefix('[')
        .and_then(|line| line.strip_suffix(']'))
        .or_else(|| {
            line.strip_prefix('【')
                .and_then(|line| line.strip_suffix('】'))
        })
        .or_else(|| line.strip_suffix([':', '：']))?
        .trim();
    SECTION.is_match(name).then_some(name)
}

fn musical_metadata(score: &mut Score, lyric: &str) -> bool {
    let mut found = false;
    let mut next_capo: Option<u8> = None;
    let mut next_original_key: Option<String> = None;
    let mut next_selected_key: Option<String> = None;
    let stripped = MUSICAL_META.replace_all(lyric, |tag: &regex::Captures<'_>| {
        found = true;
        if let Some(capo) = tag.get(3) {
            next_capo = Some(crate::parse_capo(capo.as_str()));
        } else {
            let key = tag[2]
                .replace('♯', "#")
                .replace('♭', "b")
                .to_ascii_lowercase();
            let key = format!("{}{}", key[..1].to_ascii_uppercase(), &key[1..]);
            if &tag[1] == "原调" {
                next_original_key = Some(key);
            } else {
                next_selected_key = Some(key);
            }
        }
        ""
    });
    let matched = found
        && stripped
            .chars()
            .all(|c| c.is_whitespace() || ",，;；|｜/·-—()（）:：".contains(c));
    if matched {
        if let Some(fret) = next_capo {
            if fret == 0 {
                score.other.remove("Capo");
            } else {
                score.other.insert("Capo".into(), fret.to_string().into());
            }
        }
        if let Some(key) = next_original_key {
            score.original_key = key;
        }
        if let Some(key) = next_selected_key {
            score.selected_key = key;
        }
    }
    matched
}

fn group_rows(mut rows: Vec<Row>, timed: bool) -> Vec<LyricLine> {
    if timed {
        rows.sort_by_key(|row| row.time);
    }
    let gap_threshold = if timed && rows.len() >= 6 {
        let mut gaps = rows
            .windows(2)
            .map(|pair| pair[1].time - pair[0].time)
            .filter(|&gap| gap > 1000)
            .collect::<Vec<_>>();
        gaps.sort_unstable();
        (gaps.len() >= 3).then(|| (gaps[gaps.len() / 2] * 22 / 10).max(80_000))
    } else {
        None
    };
    let starts = rows
        .iter()
        .enumerate()
        .map(|(index, row)| {
            row.line.other.contains_key("PartTitle")
                || (!timed && row.blank_before)
                || gap_threshold
                    .is_some_and(|gap| index > 0 && row.time - rows[index - 1].time >= gap)
        })
        .collect::<Vec<_>>();
    let segmented = starts.iter().any(|&start| start);
    let mut number = 0;
    rows.into_iter()
        .zip(starts)
        .enumerate()
        .map(|(index, (mut row, start))| {
            if start || (index == 0 && segmented) {
                number += 1;
                row.line
                    .other
                    .entry("PartTitle")
                    .or_insert_with(|| format!("段落 {number}").into());
            }
            row.line
        })
        .collect()
}
