use crate::{MAX_PACK_BYTES, PracticePack, invalid};
use std::io::{self, Cursor, Read, Seek, SeekFrom, Write};
use zip::{CompressionMethod, ZipWriter, write::SimpleFileOptions};

impl crate::BackingMetadata {
    pub fn for_audio(score: &crate::Score, filename: &str, audio: &[u8]) -> io::Result<Self> {
        let filename = filename
            .rsplit(['/', '\\'])
            .next()
            .unwrap_or_default()
            .trim();
        let extension = audio_extension(audio, filename)?;
        Ok(Self {
            schema_version: 1,
            title: score.title.clone(),
            audio_entry: format!("audio/backing.{extension}"),
            original_file_name: if filename.is_empty() {
                format!("backing.{extension}")
            } else {
                filename.into()
            },
            base_bpm: score_bpm(score),
            ..Self::default()
        })
    }
}

fn score_bpm(score: &crate::Score) -> i32 {
    score
        .other
        .get("Bpm")
        .and_then(serde_json::Value::as_i64)
        .filter(|bpm| (24..=240).contains(bpm))
        .unwrap_or(80) as i32
}

impl PracticePack {
    /// Write the three entries understood by the legacy Windows practice-pack importer.
    pub fn into_archive(mut self) -> io::Result<Vec<u8>> {
        let audio = self
            .audio
            .take()
            .filter(|audio| !audio.is_empty())
            .ok_or_else(|| invalid("当前曲谱没有可导出的伴奏。"))?;
        let backing = self
            .backing
            .take()
            .ok_or_else(|| invalid("当前曲谱缺少伴奏设置。"))?;
        let output = Cursor::new(Vec::new());
        Self::write_archive(self.score, backing, Cursor::new(audio), output).map(Cursor::into_inner)
    }

    /// Same format as the old exporter, but streams the audio and archive through native files.
    /// The output must be empty, seekable and positioned at zero.
    pub fn write_archive<R: Read + Seek, W: Write + Seek>(
        mut score: crate::Score,
        mut backing: crate::BackingMetadata,
        mut audio: R,
        mut output: W,
    ) -> io::Result<W> {
        if output.seek(SeekFrom::End(0))? != 0 {
            return Err(invalid("练琴包的输出文件不是空文件。"));
        }
        output.rewind()?;
        let audio_len = audio.seek(SeekFrom::End(0))?;
        if audio_len == 0 || audio_len > MAX_PACK_BYTES {
            return Err(invalid("练琴包的伴奏为空或超过 64 MiB。"));
        }
        audio.rewind()?;
        let mut header = [0; 16];
        let header_len = usize::try_from(audio_len.min(header.len() as u64)).map_err(invalid)?;
        audio.read_exact(&mut header[..header_len])?;
        audio.rewind()?;
        let extension = audio_extension(&header[..header_len], &backing.audio_entry)?;
        let original = backing
            .original_file_name
            .rsplit(['/', '\\'])
            .next()
            .unwrap_or_default();
        let name = format!("backing.{extension}");
        backing.audio_entry = format!("audio/{name}");
        backing.original_file_name = if original.trim().is_empty() {
            name
        } else {
            original.to_owned()
        };
        if backing.title.trim().is_empty() {
            backing.title = score.title.clone();
        }
        backing.schema_version = 1;
        if !(24..=240).contains(&backing.base_bpm) {
            backing.base_bpm = score_bpm(&score);
        }
        score.other.insert("Bpm".into(), backing.base_bpm.into());
        if !backing.sync_offset_sec.is_finite() {
            return Err(invalid("伴奏同步偏移无效。"));
        }
        backing.sync_offset_sec =
            ((backing.sync_offset_sec * 1000.0).round() / 1000.0).clamp(-600.0, 36000.0);
        let score_json = serde_json::to_vec(&score).map_err(invalid)?;
        let backing_json = serde_json::to_vec(&backing).map_err(invalid)?;
        if audio_len + score_json.len() as u64 + backing_json.len() as u64 > MAX_PACK_BYTES {
            return Err(invalid("练琴包解压后的数据超过 64 MiB。"));
        }
        let mut zip = ZipWriter::new(output);
        let compressed =
            SimpleFileOptions::default().compression_method(CompressionMethod::Deflated);
        zip.start_file("song.xianpu.json", compressed)
            .map_err(invalid)?;
        zip.write_all(&score_json)?;
        zip.start_file("backing.json", compressed)
            .map_err(invalid)?;
        zip.write_all(&backing_json)?;
        let audio_options = if extension == "wav" {
            compressed
        } else {
            SimpleFileOptions::default().compression_method(CompressionMethod::Stored)
        };
        zip.start_file(&backing.audio_entry, audio_options)
            .map_err(invalid)?;
        if io::copy(&mut audio.take(audio_len + 1), &mut zip)? != audio_len {
            return Err(invalid("导出期间伴奏文件有变化，请重新选择后再发送。"));
        }
        let mut output = zip.finish().map_err(invalid)?;
        if output.seek(SeekFrom::End(0))? > MAX_PACK_BYTES {
            return Err(invalid("练琴包超过 64 MiB。"));
        }
        output.rewind()?;
        Ok(output)
    }
}

fn audio_extension(bytes: &[u8], entry: &str) -> io::Result<&'static str> {
    let extension = if bytes.starts_with(b"RIFF") && bytes.get(8..12) == Some(b"WAVE") {
        "wav"
    } else if bytes.starts_with(b"fLaC") {
        "flac"
    } else if bytes.starts_with(b"OggS") {
        "ogg"
    } else if bytes.get(4..8) == Some(b"ftyp") {
        "m4a"
    } else if bytes.starts_with(&[0x30, 0x26, 0xB2, 0x75, 0x8E, 0x66, 0xCF, 0x11]) {
        "wma"
    } else if bytes.starts_with(b"ID3") {
        if entry.to_ascii_lowercase().ends_with(".aac") {
            "aac"
        } else {
            "mp3"
        }
    } else if matches!(bytes, [0xff, marker, ..] if marker & 0xf6 == 0xf0) {
        "aac"
    } else if matches!(bytes, [0xff, marker, ..] if marker & 0xe6 >= 0xe2) {
        "mp3"
    } else {
        return Err(invalid("伴奏文件头与受支持的格式不符。"));
    };
    Ok(extension)
}
