use super::{
    ImportedScore, MAX_IMPORT_BYTES, activate_with_seq, activation_seq_header,
    decode_imported_score, store_import_with_seq, upload,
};
use crate::backing::{self, BackingInfo, BackingState, TabPreviewCacheKey, TabPreviewRequest};
use crate::platform;
use serde::{Deserialize, Serialize};
use std::sync::Mutex;
use stringnote_library::{HistoryAction, Library, ScoreState};
use stringnote_score::{
    ChordEdit, LyricStructureEdit, MAX_LYRIC_BYTES, PracticePack, Score, ScoreDetails,
    ScoreHeaderEdit, TabEdit, Transpose, decode_json,
};
use tauri::{AppHandle, Emitter, State, ipc::Request};

#[tauri::command(async)]
pub(crate) fn create_score(
    state: State<'_, BackingState>,
    library: State<'_, Mutex<Library>>,
    category: Option<String>,
    activation_seq: Option<u64>,
) -> Result<ImportedScore, String> {
    let mut score = Score::new_lyric_score();
    let category = category
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty() && *value != "未分类");
    score.set_category(category.unwrap_or("弹唱"))?;
    store_import_with_seq(
        PracticePack {
            score,
            audio: None,
            backing: None,
        },
        &library,
        &state,
        activation_seq,
    )
}

#[tauri::command(async)]
pub(crate) fn edit_score_details(
    library: State<'_, Mutex<Library>>,
    id: &str,
    revision: i64,
    details: ScoreDetails,
) -> Result<ScoreState, String> {
    library
        .lock()
        .map_err(|error| error.to_string())?
        .edit(id, revision, |score| score.edit_details(details))
        .map_err(|error| error.to_string())
}

#[derive(Serialize)]
pub(crate) struct HeaderScoreState {
    #[serde(flatten)]
    pub(super) state: ScoreState,
    pub(super) backing: Option<BackingInfo>,
}

#[tauri::command(async)]
pub(crate) fn edit_score_header(
    library: State<'_, Mutex<Library>>,
    id: &str,
    revision: i64,
    edit: ScoreHeaderEdit,
) -> Result<HeaderScoreState, String> {
    let (state, backing) = library
        .lock()
        .map_err(|error| error.to_string())?
        .edit_header(id, revision, edit)
        .map_err(|error| error.to_string())?;
    Ok(HeaderScoreState {
        state,
        backing: backing.map(BackingInfo::from),
    })
}

#[tauri::command(async)]
pub(crate) fn set_score_column_mode(
    library: State<'_, Mutex<Library>>,
    id: &str,
    revision: i64,
    mode: u8,
) -> Result<ScoreState, String> {
    library
        .lock()
        .map_err(|error| error.to_string())?
        .edit(id, revision, |score| score.set_column_mode(mode))
        .map_err(|error| error.to_string())
}

#[tauri::command(async)]
pub(crate) fn duplicate_library_score(
    library: State<'_, Mutex<Library>>,
    state: State<'_, BackingState>,
    id: &str,
    revision: i64,
    activation_seq: Option<u64>,
) -> Result<ImportedScore, String> {
    let entry = library
        .lock()
        .map_err(|error| error.to_string())?
        .duplicate_score(id, revision)
        .map_err(|error| error.to_string())?;
    activate_with_seq(entry, &state, activation_seq)
}

#[tauri::command(async)]
pub(crate) fn delete_library_score(
    library: State<'_, Mutex<Library>>,
    state: State<'_, BackingState>,
    id: &str,
    revision: i64,
) -> Result<(), String> {
    library
        .lock()
        .map_err(|error| error.to_string())?
        .delete_score(id, revision)
        .map_err(|error| error.to_string())?;
    state.clear_if_score(id)?;
    Ok(())
}

#[tauri::command(async)]
pub(crate) fn import_score(
    request: Request<'_>,
    state: State<'_, BackingState>,
    library: State<'_, Mutex<Library>>,
) -> Result<ImportedScore, String> {
    let activation_seq = activation_seq_header(&request)?;
    let bytes = upload(&request, MAX_IMPORT_BYTES)?;
    import_score_bytes_with_seq(&bytes, &library, &state, activation_seq)
}

#[cfg(test)]
fn import_score_bytes(
    bytes: &[u8],
    library: &Mutex<Library>,
    backing: &BackingState,
) -> Result<ImportedScore, String> {
    import_score_bytes_with_seq(bytes, library, backing, None)
}

fn import_score_bytes_with_seq(
    bytes: &[u8],
    library: &Mutex<Library>,
    backing: &BackingState,
    activation_seq: Option<u64>,
) -> Result<ImportedScore, String> {
    store_import_with_seq(decode_imported_score(bytes)?, library, backing, activation_seq)
}

#[tauri::command(async)]
pub(crate) fn import_platform_open(
    inbox: State<'_, platform::file_open::OpenInbox>,
    backing: State<'_, BackingState>,
    library: State<'_, Mutex<Library>>,
    id: u64,
    activation_seq: Option<u64>,
) -> Result<ImportedScore, String> {
    use std::io::Read;
    let path = inbox.take(id)?;
    if !path.is_file() {
        return Err("找不到要打开的曲谱或练琴包。".into());
    }
    let file = std::fs::File::open(&path).map_err(|error| error.to_string())?;
    let mut bytes = Vec::new();
    file.take(MAX_IMPORT_BYTES as u64 + 1)
        .read_to_end(&mut bytes)
        .map_err(|error| error.to_string())?;
    if bytes.is_empty() || bytes.len() > MAX_IMPORT_BYTES {
        return Err("请选择 64 MiB 以内的非空曲谱或练琴包。".into());
    }
    let name = path
        .file_name()
        .unwrap_or_default()
        .to_string_lossy()
        .to_ascii_lowercase();
    if (name.ends_with(".xianpu.zip") || name.ends_with(".xianpupack")) != bytes.starts_with(b"PK") {
        return Err("文件内容与曲谱或练琴包的后缀不一致。".into());
    }
    import_score_bytes_with_seq(&bytes, &library, &backing, activation_seq)
}

#[tauri::command(async)]
pub(crate) fn set_score_chord_presentation(
    library: State<'_, Mutex<Library>>,
    id: &str,
    revision: i64,
    mode: &str,
    overview: bool,
) -> Result<ScoreState, String> {
    library
        .lock()
        .map_err(|error| error.to_string())?
        .edit(id, revision, |score| {
            score.set_chord_presentation(mode, overview)
        })
        .map_err(|error| error.to_string())
}

#[tauri::command(async)]
pub(crate) fn ai_arrangement_source(
    library: State<'_, Mutex<Library>>,
    id: &str,
    revision: i64,
) -> Result<stringnote_score::ArrangementSource, String> {
    let json = library
        .lock()
        .map_err(|error| error.to_string())?
        .export_score(id, revision)
        .map_err(|error| error.to_string())?;
    let score: Score = decode_json(json.as_bytes()).map_err(|error| error.to_string())?;
    Ok(score.arrangement_source())
}

#[tauri::command(async)]
pub(crate) fn append_ai_score(
    library: State<'_, Mutex<Library>>,
    id: &str,
    revision: i64,
    incoming: Score,
    preserve_intro: Option<bool>,
) -> Result<ScoreState, String> {
    library
        .lock()
        .map_err(|error| error.to_string())?
        .edit(id, revision, |score| {
            score.append_score_content(incoming, preserve_intro.unwrap_or(false))
        })
        .map_err(|error| error.to_string())
}

#[tauri::command(async)]
pub(crate) fn import_lyrics(
    request: Request<'_>,
    state: State<'_, BackingState>,
    library: State<'_, Mutex<Library>>,
) -> Result<ImportedScore, String> {
    let activation_seq = activation_seq_header(&request)?;
    let payload = upload(&request, MAX_LYRIC_BYTES + 1024)?;
    let separator = payload
        .iter()
        .position(|&byte| byte == 0)
        .ok_or("歌词导入请求缺少标题。")?;
    let title = std::str::from_utf8(&payload[..separator]).map_err(|error| error.to_string())?;
    let score = Score::import_lyrics(&payload[separator + 1..], title)
        .map_err(|error| error.to_string())?;
    store_import_with_seq(
        PracticePack {
            score,
            audio: None,
            backing: None,
        },
        &library,
        &state,
        activation_seq,
    )
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct MoveChordRequest {
    pub(super) line_index: usize,
    pub(super) chord_index: usize,
    pub(super) position: i32,
    pub(super) before_char: bool,
    pub(super) target_line_index: Option<usize>,
}

#[tauri::command(async)]
pub(crate) fn move_chord(
    library: State<'_, Mutex<Library>>,
    id: &str,
    revision: i64,
    request: MoveChordRequest,
) -> Result<ScoreState, String> {
    library
        .lock()
        .map_err(|error| error.to_string())?
        .edit(id, revision, |score| {
            score.relocate_chord(
                request.line_index,
                request.chord_index,
                request.target_line_index.unwrap_or(request.line_index),
                request.position,
                request.before_char,
            )
        })
        .map_err(|error| error.to_string())
}

#[tauri::command(async)]
pub(crate) fn edit_chord(
    library: State<'_, Mutex<Library>>,
    id: &str,
    revision: i64,
    line_index: usize,
    edit: ChordEdit,
) -> Result<ScoreState, String> {
    library
        .lock()
        .map_err(|error| error.to_string())?
        .edit(id, revision, |score| score.edit_chord(line_index, edit))
        .map_err(|error| error.to_string())
}

#[tauri::command(async)]
pub(crate) fn remove_score_palette_chord(
    library: State<'_, Mutex<Library>>,
    id: &str,
    revision: i64,
    key: &str,
    name: &str,
) -> Result<ScoreState, String> {
    library
        .lock()
        .map_err(|error| error.to_string())?
        .edit(id, revision, |score| score.remove_palette_chord(key, name))
        .map_err(|error| error.to_string())
}

#[tauri::command(async)]
pub(crate) fn add_score_palette_chord(
    library: State<'_, Mutex<Library>>,
    id: &str,
    revision: i64,
    entry: stringnote_score::CustomPaletteChord,
) -> Result<ScoreState, String> {
    library
        .lock()
        .map_err(|error| error.to_string())?
        .edit(id, revision, |score| score.add_palette_chord(entry))
        .map_err(|error| error.to_string())
}

#[tauri::command(async)]
pub(crate) fn optimize_score_voicings(
    library: State<'_, Mutex<Library>>,
    id: &str,
    revision: i64,
) -> Result<ScoreState, String> {
    library
        .lock()
        .map_err(|error| error.to_string())?
        .edit(id, revision, |score| {
            score.optimize_chord_voicings();
            Ok(())
        })
        .map_err(|error| error.to_string())
}

#[tauri::command(async)]
pub(crate) fn edit_lyric(
    library: State<'_, Mutex<Library>>,
    id: &str,
    revision: i64,
    line_index: usize,
    text: &str,
    alternate: Option<&str>,
) -> Result<ScoreState, String> {
    library
        .lock()
        .map_err(|error| error.to_string())?
        .edit(id, revision, |score| {
            let line = score.lines.get_mut(line_index).ok_or("歌词行不存在。")?;
            if let Some(alternate) = alternate {
                return line.edit_stacked_text(text, alternate);
            }
            line.edit_text(text);
            Ok(())
        })
        .map_err(|error| error.to_string())
}

#[tauri::command(async)]
pub(crate) fn align_stacked_lyrics(primary: &str, alternate: &str) -> String {
    alternate
        .split('\n')
        .map(|row| stringnote_score::align_alternate_lyric(primary, row))
        .collect::<Vec<_>>()
        .join("\n")
}

#[tauri::command(async)]
pub(crate) fn edit_lyric_structure(
    library: State<'_, Mutex<Library>>,
    id: &str,
    revision: i64,
    edit: LyricStructureEdit,
) -> Result<ScoreState, String> {
    library
        .lock()
        .map_err(|error| error.to_string())?
        .edit(id, revision, |score| score.edit_lyric_structure(edit))
        .map_err(|error| error.to_string())
}

#[tauri::command(async)]
pub(crate) fn preview_lyric_structure(
    library: State<'_, Mutex<Library>>,
    id: &str,
    revision: i64,
    edits: Vec<LyricStructureEdit>,
) -> Result<Score, String> {
    let json = library
        .lock()
        .map_err(|error| error.to_string())?
        .export_score(id, revision)
        .map_err(|error| error.to_string())?;
    let mut score: Score = decode_json(json.as_bytes()).map_err(|error| error.to_string())?;
    score.edit_lyric_structure(LyricStructureEdit::Batch { edits })?;
    Ok(score)
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct StartTabPreviewRequest {
    pub(super) id: String,
    pub(super) revision: i64,
    pub(super) section: usize,
    pub(super) bpm: f64,
    pub(super) tone: Option<String>,
    pub(super) loop_bars: Option<[usize; 2]>,
    pub(super) count_in: Option<bool>,
    pub(super) from_editor: Option<bool>,
    pub(super) editor_session: Option<String>,
    pub(super) click_volume: Option<f32>,
    pub(super) start_bar: Option<usize>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct PrewarmTabPreviewRequest {
    pub(super) id: String,
    pub(super) revision: i64,
    pub(super) section: usize,
    pub(super) bpm: f64,
    pub(super) tone: Option<String>,
}

#[tauri::command(async)]
pub(crate) fn prewarm_tab_preview(
    library: State<'_, Mutex<Library>>,
    state: State<'_, BackingState>,
    request: PrewarmTabPreviewRequest,
) -> Result<(), String> {
    let tone = backing::guitar_tone(request.tone.as_deref().unwrap_or("steel"))?;
    let json = library
        .lock()
        .map_err(|error| error.to_string())?
        .export_score(&request.id, request.revision)
        .map_err(|error| error.to_string())?;
    let score: Score = decode_json(json.as_bytes()).map_err(|error| error.to_string())?;
    let steps = score.tab_editor_preview(request.section, None)?;
    let cache_key = TabPreviewCacheKey::new(
        request.id.clone(),
        request.revision,
        request.section,
        None,
        false,
        request.bpm,
        tone,
    );
    state.prewarm_tab_preview(&request.id, cache_key, steps, request.bpm, tone)
}

#[tauri::command(async)]
pub(crate) fn start_tab_preview(
    app: AppHandle,
    library: State<'_, Mutex<Library>>,
    state: State<'_, BackingState>,
    request: StartTabPreviewRequest,
    generation: u32,
) -> Result<(), String> {
    let tone = backing::guitar_tone(request.tone.as_deref().unwrap_or("steel"))?;
    let json = library
        .lock()
        .map_err(|error| error.to_string())?
        .export_score(&request.id, request.revision)
        .map_err(|error| error.to_string())?;
    let score: Score = decode_json(json.as_bytes()).map_err(|error| error.to_string())?;
    let from_editor = request.from_editor.unwrap_or(false);
    let steps = match (from_editor, request.loop_bars) {
        (true, range) => score.tab_editor_preview(request.section, range)?,
        (false, Some(range)) => score.tab_loop_preview(request.section, range)?,
        (false, None) => score.tab_editor_preview(request.section, None)?,
    };
    let meter = steps
        .first()
        .filter(|_| request.count_in.unwrap_or(false))
        .map(|step| score.tab_sections[request.section].playback_meter(step.bar));
    let click = request.click_volume.map(|gain| {
        let tab = &score.tab_sections[request.section];
        let meters = (0..tab.bars.len())
            .map(|bar| tab.playback_meter(bar))
            .collect();
        (meters, gain)
    });
    let cache_key = TabPreviewCacheKey::new(
        request.id,
        request.revision,
        request.section,
        request.loop_bars,
        from_editor,
        request.bpm,
        tone,
    );
    let stopped_metro = state.start_tab_preview(
        TabPreviewRequest {
            cache_key: Some(cache_key),
            steps,
            bpm: request.bpm,
            tone,
            looping: request.loop_bars.is_some(),
            count_in: meter,
            follow_columns: from_editor,
            editor_session: request.editor_session,
            click,
            start_bar: request.start_bar,
        },
        generation,
    )?;
    if let Some(status) = stopped_metro {
        let _ = app.emit("stringnote-metronome-changed", status);
        crate::platform::sync_tray_tooltip(&app);
    }
    Ok(())
}

#[tauri::command(async)]
pub(crate) fn tab_midi_steps(
    library: State<'_, Mutex<Library>>,
    id: &str,
    revision: i64,
    section: usize,
) -> Result<Vec<stringnote_score::TabPlaybackStep>, String> {
    let json = library
        .lock()
        .map_err(|error| error.to_string())?
        .export_score(id, revision)
        .map_err(|error| error.to_string())?;
    let score: Score = decode_json(json.as_bytes()).map_err(|error| error.to_string())?;
    score.tab_editor_preview(section, None).map_err(str::to_owned)
}

#[tauri::command(async)]
pub(crate) fn lyric_midi_pitches(
    library: State<'_, Mutex<Library>>,
    id: &str,
    revision: i64,
) -> Result<std::collections::BTreeMap<String, Vec<u8>>, String> {
    let json = library
        .lock()
        .map_err(|error| error.to_string())?
        .export_score(id, revision)
        .map_err(|error| error.to_string())?;
    let score: Score = decode_json(json.as_bytes()).map_err(|error| error.to_string())?;
    Ok(score.lyric_midi_pitches())
}

#[tauri::command(async)]
pub(crate) fn edit_tab(
    library: State<'_, Mutex<Library>>,
    id: &str,
    revision: i64,
    edit: TabEdit,
) -> Result<ScoreState, String> {
    library
        .lock()
        .map_err(|error| error.to_string())?
        .edit(id, revision, |score| score.edit_tab(edit))
        .map_err(|error| error.to_string())
}

#[tauri::command(async)]
pub(crate) fn transpose_score(
    library: State<'_, Mutex<Library>>,
    id: &str,
    revision: i64,
    edit: Transpose,
) -> Result<ScoreState, String> {
    library
        .lock()
        .map_err(|error| error.to_string())?
        .edit(id, revision, |score| score.transpose(edit))
        .map_err(|error| error.to_string())
}

#[tauri::command(async)]
pub(crate) fn apply_capo_recommendation(
    library: State<'_, Mutex<Library>>,
    id: &str,
    revision: i64,
    to_key: String,
    capo: u8,
) -> Result<ScoreState, String> {
    library
        .lock()
        .map_err(|error| error.to_string())?
        .edit(id, revision, |score| {
            score.apply_capo_recommendation(to_key, capo)
        })
        .map_err(|error| error.to_string())
}

#[tauri::command(async)]
pub(crate) fn move_score_history(
    library: State<'_, Mutex<Library>>,
    id: &str,
    revision: i64,
    action: HistoryAction,
) -> Result<HeaderScoreState, String> {
    let (state, backing) = library
        .lock()
        .map_err(|error| error.to_string())?
        .move_history_with_backing(id, revision, action)
        .map_err(|error| error.to_string())?;
    Ok(HeaderScoreState { state, backing: backing.map(BackingInfo::from) })
}

#[tauri::command(async)]
pub(crate) fn export_practice_pack(
    library: State<'_, Mutex<Library>>,
    id: &str,
    revision: i64,
) -> Result<tauri::ipc::Response, String> {
    let entry = library
        .lock()
        .map_err(|error| error.to_string())?
        .load(id)
        .map_err(|error| error.to_string())?;
    if entry.revision != revision {
        return Err("曲谱已更新，请重新打开。".into());
    }
    entry
        .pack
        .into_archive()
        .map(tauri::ipc::Response::new)
        .map_err(|error| error.to_string())
}

#[tauri::command(async)]
pub(crate) fn export_score(
    library: State<'_, Mutex<Library>>,
    id: &str,
    revision: i64,
) -> Result<String, String> {
    library
        .lock()
        .map_err(|error| error.to_string())?
        .export_score(id, revision)
        .map_err(|error| error.to_string())
}

#[tauri::command(async)]
pub(crate) fn set_score_favorite(
    library: State<'_, Mutex<Library>>,
    id: &str,
    revision: i64,
    favorite: bool,
) -> Result<ScoreState, String> {
    library
        .lock()
        .map_err(|error| error.to_string())?
        .edit(id, revision, |score| {
            score.set_favorite(favorite);
            Ok(())
        })
        .map_err(|error| error.to_string())
}

#[cfg(test)]
mod score_import_tests {
    use super::*;
    use crate::commands::test_pcm_wav;
    use std::path::PathBuf;
    use stringnote_score::decode_score_file;

    #[test]
    fn practice_pack_rejects_unplayable_audio_before_any_library_write() {
        let directory = tempfile::tempdir().unwrap();
        let library = Mutex::new(Library::open(directory.path()).unwrap());
        let backing = BackingState::default();
        let existing =
            import_score_bytes(br#"{"Title":"Existing","Lines":[]}"#, &library, &backing).unwrap();
        let archive = |channels| {
            PracticePack {
                score: decode_score_file(br#"{"Title":"Practice","Lines":[]}"#).unwrap(),
                backing: Some(stringnote_score::BackingMetadata {
                    audio_entry: "audio/practice.wav".into(),
                    ..stringnote_score::BackingMetadata::default()
                }),
                audio: Some(test_pcm_wav(channels)),
            }
            .into_archive()
            .unwrap()
        };

        let error = import_score_bytes(&archive(4), &library, &backing)
            .err()
            .unwrap();
        assert!(
            error.contains("未导入") && error.contains("立体声"),
            "{error}"
        );
        assert_eq!(library.lock().unwrap().song_count().unwrap(), 1);
        assert_eq!(
            library.lock().unwrap().score_meta(&existing.id).unwrap().revision,
            existing.revision
        );
        assert_eq!(
            std::fs::read_dir(directory.path().join("assets"))
                .unwrap()
                .count(),
            0
        );

        let good = import_score_bytes(&archive(2), &library, &backing).unwrap();
        assert!(good.backing.is_some());
        assert_eq!(library.lock().unwrap().song_count().unwrap(), 2);
    }

    #[test]
    fn invalid_score_file_never_creates_a_library_entry() {
        let stamp = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let path = std::env::temp_dir().join(format!(
            "stringnote-import-{}-{stamp}",
            std::process::id()
        ));
        std::fs::create_dir(&path).unwrap();
        struct TemporaryLibrary(PathBuf);
        impl Drop for TemporaryLibrary {
            fn drop(&mut self) {
                let _ = std::fs::remove_dir_all(&self.0);
            }
        }
        let directory = TemporaryLibrary(path);
        let library = Mutex::new(Library::open(&directory.0).unwrap());
        let backing = BackingState::default();
        let opened =
            import_score_bytes(br#"{"Title":"Existing","Lines":[]}"#, &library, &backing).unwrap();
        for (file, hint) in [
            (
                br#"{"mode":"vocal","parts":[{"lines":[{"main":"lyric"}]}]}"#.as_slice(),
                "AI 识谱与编排",
            ),
            (
                br#"{"Title":"Not a score","other":true}"#,
                "不是弦笺单曲谱",
            ),
            (br#"{"Songs":[]}"#, "导入旧版曲库"),
        ] {
            let error = import_score_bytes(file, &library, &backing).err().unwrap();
            assert!(error.contains(hint), "{error}");
            let library = library.lock().unwrap();
            assert_eq!(library.song_count().unwrap(), 1);
            let existing = library.score_meta(&opened.id).unwrap();
            assert_eq!(existing.title, "Existing");
            assert_eq!(existing.revision, opened.revision);
        }
    }
}
