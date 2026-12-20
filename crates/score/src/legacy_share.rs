use crate::{Score, decode_score_file};
use std::io::{self, Read};

mod body;

const MAX_COMPRESSED: usize = 256 * 1024;
const MAX_DECOMPRESSED: usize = 2 * 1024 * 1024;

pub fn decode_legacy_share_v1(compressed: &[u8]) -> io::Result<Score> {
    decode_score_file(&decompress(compressed)?)
}

fn decompress(compressed: &[u8]) -> io::Result<Vec<u8>> {
    if compressed.is_empty() || compressed.len() > MAX_COMPRESSED {
        return Err(io::Error::other("口令数据长度异常，请确认已完整复制。"));
    }
    let mut raw = Vec::new();
    brotli::Decompressor::new(compressed, 4096)
        .take(MAX_DECOMPRESSED as u64 + 1)
        .read_to_end(&mut raw)
        .map_err(|_| io::Error::other("旧版口令解压失败，请确认已完整复制。"))?;
    if raw.len() > MAX_DECOMPRESSED {
        return Err(io::Error::other("解压后的口令超过 2 MiB。"));
    }
    Ok(raw)
}

pub fn decode_legacy_share_v2(envelope: &[u8]) -> io::Result<Score> {
    let (version, encoding, raw) = unpack_v2(envelope)?;
    let mut reader = body::Reader { bytes: &raw, encoding };
    let mut score = reader.heading()?;
    score.lines = reader.lyrics()?;
    score.tab_sections = reader.tabs(version)?;
    if !reader.bytes.is_empty() {
        return Err(io::Error::other("旧版 v2 口令包含未识别的正文。"));
    }
    Ok(score)
}

fn unpack_v2(envelope: &[u8]) -> io::Result<(u8, &'static encoding_rs::Encoding, Vec<u8>)> {
    if !(10..=MAX_COMPRESSED).contains(&envelope.len()) || !envelope.starts_with(b"XP") {
        return Err(io::Error::other("旧版 v2 口令头部或长度无效。"));
    }
    let version = envelope[2] & 0x7f;
    if !(2..=5).contains(&version) {
        return Err(io::Error::other("不支持此旧版口令版本。"));
    }
    let (data, trailer) = envelope.split_at(envelope.len() - 4);
    if crc32fast::hash(data).to_be_bytes() != trailer {
        return Err(io::Error::other("旧版 v2 口令校验失败。"));
    }
    let encoding = if envelope[2] & 0x80 == 0 { encoding_rs::UTF_8 } else { encoding_rs::GB18030 };
    Ok((version, encoding, decompress(&data[3..])?))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_legacy_v2_score_heading_and_columnar_lyrics() {
        for encoding in [encoding_rs::UTF_8, encoding_rs::GB18030] {
            let mut raw = vec![0xe7, 2];
            let string = |out: &mut Vec<u8>, value: &str| {
                let (bytes, _, _) = encoding.encode(value);
                out.push(bytes.len() as u8);
                out.extend_from_slice(&bytes);
            };
            for value in ["旧谱", "歌手", "Am", "Bm", "2"] {
                string(&mut raw, value);
            }
            raw.extend([96, 2, 2, 0]);
            string(&mut raw, "主歌😀\n副歌");
            raw.extend([1, 0]);
            string(&mut raw, "主歌");
            raw.extend([1, 0, 4, 1, 1, 1, 0, 1]);
            string(&mut raw, "叠行");
            raw.push(2);
            string(&mut raw, "Am\tAm-0");
            string(&mut raw, "G");
            raw.extend([2, 0, 0, 1, 17, 14, 0]);

            let mut reader = body::Reader { bytes: &raw, encoding };
            let mut score = reader.heading().unwrap();
            score.lines = reader.lyrics().unwrap();
            let value = serde_json::to_value(score).unwrap();
            assert_eq!(value["Title"], "旧谱");
            assert_eq!(value["OriginalKey"], "Bm");
            assert_eq!(value["Bpm"], 96);
            assert_eq!(value["ChordDisplayMode"], "first-diagram");
            assert_eq!(value["Lines"][0]["Text"], "主歌😀");
            assert_eq!(value["Lines"][0]["PartTitle"], "主歌");
            assert_eq!(value["Lines"][0]["RepeatCount"], 2);
            assert_eq!(value["Lines"][0]["AltLyrics"][0], "叠行");
            assert_eq!(value["Lines"][1]["IsReferenceLine"], true);
            assert_eq!(value["Lines"][0]["Chords"][0]["ShapeId"], "Am-0");
            assert_eq!(value["Lines"][0]["Chords"][0]["Position"], 4);
            assert_eq!(value["Lines"][0]["Chords"][0]["BeforeChar"], true);
            assert_eq!(value["Lines"][0]["Chords"][1]["Position"], 0);
            assert_eq!(reader.bytes, [0]);
        }
    }

    #[test]
    fn validates_legacy_envelope_before_unpacking() {
        for version in 2..=5 {
            let raw = b"fixture lyrics";
            let mut envelope = vec![b'X', b'P', version | 0x80];
            brotli::CompressorReader::new(raw.as_slice(), 4096, 11, 22)
                .read_to_end(&mut envelope).unwrap();
            envelope.extend(crc32fast::hash(&envelope).to_be_bytes());
            let (decoded_version, encoding, decoded) = unpack_v2(&envelope).unwrap();
            assert_eq!(decoded_version, version);
            assert_eq!(encoding, encoding_rs::GB18030);
            assert_eq!(decoded, raw);
            envelope[3] ^= 1;
            assert!(unpack_v2(&envelope).unwrap_err().to_string().contains("校验"));
            assert!(unpack_v2(&envelope[..9]).is_err());
        }
    }
}
