use super::{MAX_COLUMNS, TabBar, TabNote};

pub(super) fn parse(text: &str, default_columns: i32) -> Result<Vec<TabBar>, &'static str> {
    let rows: Vec<_> = text
        .lines()
        .map(str::trim)
        .filter(|line| !line.is_empty())
        .collect();
    if rows.is_empty() || rows.len() % 6 != 0 {
        return Err("请粘贴六行一组、用 | 分隔小节的文本 TAB。");
    }
    let mut bars = Vec::new();
    for staff in rows.as_chunks::<6>().0 {
        let rows: Vec<Vec<&str>> = staff
            .iter()
            .map(|line| {
                let (_, body) = line.split_once('|').ok_or("每根弦需要用 | 标出小节。")?;
                if !body.is_ascii() {
                    return Err("弦谱正文须使用 ASCII 字符。");
                }
                Ok(body.strip_suffix('|').unwrap_or(body).split('|').collect())
            })
            .collect::<Result<_, _>>()?;
        if rows.iter().any(|row| row.len() != rows[0].len()) {
            return Err("六根弦的小节数不一致。");
        }
        for index in 0..rows[0].len() {
            let width = rows
                .iter()
                .map(|row| row[index].len())
                .max()
                .unwrap_or(0)
                .max(1);
            let mut cells = Vec::new();
            for (string, row) in rows.iter().enumerate() {
                for (offset, note) in parse_string(row[index], string as i32)? {
                    cells.push((offset, note));
                }
            }
            let mut columns = default_columns.clamp(4, MAX_COLUMNS);
            loop {
                let mut occupied = std::collections::BTreeSet::new();
                if cells.iter().all(|(offset, note)| {
                    occupied.insert((offset * columns as usize / width, note.string_index))
                }) {
                    break;
                }
                if columns == MAX_COLUMNS {
                    return Err("有小节超过 64 格仍无法保留全部音符，请拆成多个小节。");
                }
                columns = (columns * 2).min(MAX_COLUMNS);
            }
            let notes = cells
                .into_iter()
                .map(|(offset, mut note)| {
                    note.column = (offset * columns as usize / width) as i32;
                    note
                })
                .collect();
            bars.push(TabBar {
                column_count: columns,
                notes,
                ..TabBar::default()
            });
        }
    }
    Ok(bars)
}

fn fret(bytes: &[u8], cursor: &mut usize) -> Result<u8, &'static str> {
    let start = *cursor;
    while bytes.get(*cursor).is_some_and(u8::is_ascii_digit) {
        *cursor += 1;
    }
    std::str::from_utf8(&bytes[start..*cursor])
        .ok()
        .and_then(|digits| digits.parse::<u8>().ok())
        .filter(|&value| value <= 36)
        .ok_or("文本 TAB 品位必须在 0–36。")
}

fn parse_string(text: &str, string_index: i32) -> Result<Vec<(usize, TabNote)>, &'static str> {
    let bytes = text.as_bytes();
    let mut cursor = 0;
    let mut notes = Vec::new();
    while let Some(&symbol) = bytes.get(cursor) {
        let start = cursor;
        if symbol.eq_ignore_ascii_case(&b'x') {
            notes.push((
                start,
                TabNote {
                    string_index,
                    fret: "x".into(),
                    ..TabNote::default()
                },
            ));
            cursor += 1;
            continue;
        }
        let (prefix, mut technique) = match symbol {
            b'(' => (true, "GhostNote"),
            b'<' => (true, "NaturalHarmonic"),
            b'/' => (true, "SlideIn"),
            b'0'..=b'9' => (false, ""),
            _ => {
                cursor += 1;
                continue;
            }
        };
        if prefix {
            cursor += 1;
            if !bytes.get(cursor).is_some_and(u8::is_ascii_digit) {
                continue;
            }
        }
        let anchor = cursor;
        let value = fret(bytes, &mut cursor)?;
        let mut note = TabNote {
            string_index,
            fret: value.to_string(),
            ..TabNote::default()
        };
        if matches!(
            (symbol, bytes.get(cursor)),
            (b'(', Some(b')')) | (b'<', Some(b'>'))
        ) {
            cursor += 1;
        }
        match bytes.get(cursor) {
            Some(b'h' | b'H' | b'p' | b'P' | b's' | b'S' | b'/' | b'\\')
                if bytes.get(cursor + 1).is_some_and(u8::is_ascii_digit) =>
            {
                let link = match bytes[cursor] {
                    b'h' | b'H' => "HammerOn",
                    b'p' | b'P' => "PullOff",
                    _ => "Slide",
                };
                note.other.insert("LinkToNext".into(), link.into());
                cursor += 1;
            }
            Some(b'~' | b'\\') => {
                technique = if bytes[cursor] == b'~' {
                    "Vibrato"
                } else {
                    "SlideOut"
                };
                cursor += 1;
            }
            Some(b'b' | b'B') => {
                cursor += 1;
                technique = "BendFull";
                if bytes.get(cursor).is_some_and(u8::is_ascii_digit) {
                    let target = fret(bytes, &mut cursor)?;
                    let delta = i32::from(target) - i32::from(value);
                    let curve = if matches!(bytes.get(cursor), Some(b'r' | b'R'))
                        && bytes.get(cursor + 1).is_some_and(u8::is_ascii_digit)
                    {
                        cursor += 1;
                        let released = fret(bytes, &mut cursor)?;
                        serde_json::json!([{"Position":0,"Semitones":0},
                            {"Position":0.5,"Semitones":delta},
                            {"Position":1,"Semitones":i32::from(released)-i32::from(value)}])
                    } else {
                        serde_json::json!([{"Position":0,"Semitones":0},{"Position":1,"Semitones":delta}])
                    };
                    note.other.insert("BendCurve".into(), curve);
                }
            }
            _ => {}
        }
        if !technique.is_empty() {
            note.other.insert("Technique".into(), technique.into());
        }
        notes.push((anchor, note));
    }
    Ok(notes)
}
