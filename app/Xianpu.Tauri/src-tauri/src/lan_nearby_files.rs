//! File staging shared by nearby transfers. Scores are committed without activating playback.
use crate::{
    lan_nearby::{NearbyOffer, PayloadKind},
    lan_share,
};
use std::{
    fs::File,
    io::{Read, Seek, Write},
    path::Path,
    sync::Mutex,
};
use stringnote_library::Library;
use stringnote_score::{BackingMetadata, PracticePack, Score, decode_score_file};
use tempfile::NamedTempFile;

const SCORE_BYTES: u64 = 2 * 1024 * 1024;
const PACK_BYTES: u64 = 64 * 1024 * 1024;

pub(crate) fn describe(
    library: &Mutex<Library>,
    id: &str,
    expected_revision: Option<i64>,
    preview: Option<&Score>,
    kind: PayloadKind,
) -> Result<(String, u64), String> {
    let entry = library
        .lock()
        .map_err(|error| error.to_string())?
        .load_for_playback(id)
        .map_err(|error| error.to_string())?;
    if let Some(revision) = expected_revision
        && entry.revision != revision
    {
        return Err("曲谱刚刚更新，请关闭分享后重新打开。".into());
    }
    let score = preview.unwrap_or(&entry.pack.score);
    let title = lan_share::score_title(&score.title);
    let score_len = serde_json::to_vec(score)
        .map_err(|error| error.to_string())?
        .len() as u64;
    match kind {
        PayloadKind::Score => {
            if score_len == 0 || score_len > SCORE_BYTES {
                return Err("谱文件超过 2 MiB，请用文件分享。".into());
            }
            Ok((title, score_len))
        }
        PayloadKind::PracticePack => {
            let source = entry.audio_path.ok_or("当前曲谱没有可发送的伴奏。")?;
            if entry.pack.backing.is_none() {
                return Err("当前曲谱没有伴奏播放设置。".into());
            }
            let audio_len = std::fs::metadata(&source)
                .map_err(|_| "找不到当前曲谱的伴奏。".to_owned())?
                .len();
            let estimated = score_len.saturating_add(audio_len).saturating_add(16 * 1024);
            if audio_len == 0 || estimated > PACK_BYTES {
                return Err("练琴包超过 64 MiB，请用文件分享。".into());
            }
            Ok((title, estimated))
        }
    }
}

pub(crate) fn prepare(
    cache: &Path,
    library: &Mutex<Library>,
    id: &str,
    expected_revision: Option<i64>,
    preview: Option<Score>,
    kind: PayloadKind,
) -> Result<(String, NamedTempFile), String> {
    let entry = library
        .lock()
        .map_err(|error| error.to_string())?
        .load_for_playback(id)
        .map_err(|error| error.to_string())?;
    if let Some(revision) = expected_revision
        && entry.revision != revision
    {
        return Err("曲谱刚刚更新，请关闭分享后重新打开。".into());
    }
    let mut temporary = tempfile::Builder::new()
        .prefix("outgoing-")
        .tempfile_in(cache)
        .map_err(|error| error.to_string())?;
    let score = preview.unwrap_or(entry.pack.score);
    let title = lan_share::score_title(&score.title);
    let limit = match kind {
        PayloadKind::Score => {
            serde_json::to_writer(temporary.as_file_mut(), &score)
                .map_err(|error| error.to_string())?;
            SCORE_BYTES
        }
        PayloadKind::PracticePack => {
            let source = entry.audio_path.ok_or("当前曲谱没有可发送的伴奏。")?;
            let backing = entry.pack.backing.ok_or("当前曲谱没有伴奏播放设置。")?;
            let audio = File::open(source).map_err(|_| "找不到当前曲谱的伴奏。".to_owned())?;
            PracticePack::write_archive(score, backing, audio, temporary.as_file_mut())
                .map_err(|error| error.to_string())?;
            PACK_BYTES
        }
    };
    let file = temporary.as_file_mut();
    file.flush().map_err(|error| error.to_string())?;
    let size = file.metadata().map_err(|error| error.to_string())?.len();
    if size == 0 || size > limit {
        return Err(match kind {
            PayloadKind::Score => "谱文件超过 2 MiB，请用文件分享。",
            PayloadKind::PracticePack => "练琴包超过 64 MiB，请用文件分享。",
        }
        .into());
    }
    file.rewind().map_err(|error| error.to_string())?;
    Ok((title, temporary))
}

pub(crate) fn import(
    library: &Mutex<Library>,
    offer: &NearbyOffer,
    file: &mut File,
) -> Result<String, String> {
    let size = file.metadata().map_err(|error| error.to_string())?.len();
    if offer.bytes != size || size == 0 {
        return Err("实际文件大小与接收前显示的不一致。".into());
    }
    file.rewind().map_err(|error| error.to_string())?;
    let pack = match offer.kind {
        PayloadKind::Score => {
            if size > SCORE_BYTES {
                return Err("谱文件超出接收上限。".into());
            }
            let mut bytes = Vec::with_capacity(size as usize);
            file.take(SCORE_BYTES + 1)
                .read_to_end(&mut bytes)
                .map_err(|error| error.to_string())?;
            PracticePack {
                score: decode_score_file(&bytes).map_err(|error| error.to_string())?,
                audio: None,
                backing: None,
            }
        }
        PayloadKind::PracticePack => {
            if size > PACK_BYTES {
                return Err("练琴包超出接收上限。".into());
            }
            let pack =
                PracticePack::read(file).map_err(|error| format!("练琴包校验失败：{error}"))?;
            let backing = pack.backing.as_ref().ok_or("发来的练琴包没有伴奏设置。")?;
            let audio = pack.audio.as_ref().ok_or("发来的练琴包没有伴奏文件。")?;
            BackingMetadata::for_audio(&pack.score, &backing.audio_entry, audio)
                .map_err(|_| "练琴包的伴奏文件格式无法识别。".to_owned())?;
            pack
        }
    };
    if lan_share::score_title(&pack.score.title) != offer.title {
        return Err("实际曲名与确认接收时看到的不一致。".into());
    }
    crate::validate_practice_pack_audio(&pack)?;
    let mut library = library.lock().map_err(|error| error.to_string())?;
    // Import generates a fresh score ID. Deliberately do not use activate().
    library
        .import(pack)
        .map(|entry| entry.id)
        .map_err(|error| error.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn recording() -> (Vec<u8>, BackingMetadata) {
        let bytes = crate::test_pcm_wav(2);
        let metadata = BackingMetadata {
            audio_entry: "audio/demo.wav".into(),
            original_file_name: "demo.wav".into(),
            base_bpm: 86,
            sync_offset_sec: -0.325,
            speed_ratio: Some(0.75),
            loop_a_sec: Some(0.45),
            loop_b_sec: Some(3.35),
            ..BackingMetadata::default()
        };
        (bytes, metadata)
    }

    #[test]
    fn nearby_pack_checks_playability_before_persisting() {
        let scratch = tempfile::tempdir().unwrap();
        let root = scratch.path().join("library");
        let library = Mutex::new(Library::open(&root).unwrap());
        let pack = PracticePack {
            score: decode_score_file(br#"{"Title":"Pack","Lines":[]}"#).unwrap(),
            backing: Some(recording().1),
            audio: Some(crate::test_pcm_wav(4)),
        }.into_archive().unwrap();
        let mut staged = tempfile::tempfile().unwrap();
        staged.write_all(&pack).unwrap();
        let offer = NearbyOffer {
            id: "fixture".into(), kind: PayloadKind::PracticePack, title: "Pack".into(),
            bytes: pack.len() as u64,
        };
        assert!(import(&library, &offer, &mut staged).unwrap_err().contains("未导入"));
        assert_eq!(library.lock().unwrap().song_count().unwrap(), 0);
        assert_eq!(std::fs::read_dir(root.join("assets")).unwrap().count(), 0);
    }

    #[test]
    fn nearby_pack_preserves_backing_and_never_overwrites_existing_score() {
        let scratch = tempfile::tempdir().unwrap();
        let root = scratch.path().join("library");
        let mut library = Library::open(&root).unwrap();
        let score =
            decode_score_file(br#"{"Title":"Practice","Lines":[{"Text":"test"}]}"#).unwrap();
        let (audio, meta) = recording();
        let first = library
            .import(PracticePack {
                score,
                backing: Some(meta),
                audio: Some(audio.clone()),
            })
            .unwrap();
        let library = Mutex::new(library);
        let (title, mut staged) = prepare(
            scratch.path(),
            &library,
            &first.id,
            Some(first.revision),
            None,
            PayloadKind::PracticePack,
        )
        .unwrap();
        let mut offer = NearbyOffer {
            id: "test".into(),
            kind: PayloadKind::PracticePack,
            title,
            bytes: staged.as_file().metadata().unwrap().len(),
        };
        let second = import(&library, &offer, staged.as_file_mut()).unwrap();
        assert_ne!(first.id, second);
        let imported = library.lock().unwrap().load(&second).unwrap().pack;
        let backing = imported.backing.unwrap();
        assert_eq!(imported.audio.unwrap(), audio);
        assert_eq!(backing.sync_offset_sec, -0.325);
        assert_eq!(backing.speed_ratio, Some(0.75));
        assert_eq!(backing.loop_a_sec, Some(0.45));
        assert_eq!(backing.loop_b_sec, Some(3.35));
        assert_eq!(backing.base_bpm, 86);
        offer.title = "Does not match".into();
        assert!(import(&library, &offer, staged.as_file_mut()).is_err());
        assert_eq!(library.lock().unwrap().song_count().unwrap(), 2);
    }
}
