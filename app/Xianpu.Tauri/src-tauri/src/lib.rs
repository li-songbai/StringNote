mod backing;
mod print_pdf;

use backing::{BackingInfo, BackingState};
use serde::Serialize;
use std::{
    io::Cursor,
    path::PathBuf,
    sync::{Arc, Mutex},
};
use stringnote_library::{
    BackupSummary, Entry, HistoryAction, HistoryState, LegacyImport, Library, ScoreState, Summary,
};
use stringnote_score::{
    ChordEdit, LyricStructureEdit, MAX_LYRIC_BYTES, PracticePack, Score, ScoreDetails, TabEdit,
    Transpose, decode_json,
};
use tauri::ipc::{InvokeBody, Request};
use tauri::{Manager, State};

const MAX_IMPORT_BYTES: usize = 64 * 1024 * 1024;

#[derive(Serialize)]
struct ImportedScore {
    id: String,
    revision: i64,
    score: Score,
    history: HistoryState,
    backing: Option<BackingInfo>,
}

fn activate(entry: Entry, backing: &BackingState) -> Result<ImportedScore, String> {
    Ok(ImportedScore {
        id: entry.id,
        revision: entry.revision,
        score: entry.pack.score,
        history: entry.history,
        backing: backing.replace(entry.audio_path, entry.pack.backing)?,
    })
}

fn upload<'a>(request: &'a Request<'_>, limit: usize) -> Result<&'a [u8], String> {
    let InvokeBody::Raw(bytes) = request.body() else {
        return Err("请选择要导入的文件。".into());
    };
    if bytes.is_empty() || bytes.len() > limit {
        return Err(format!(
            "请选择 {} MiB 以内的非空文件。",
            limit / (1024 * 1024)
        ));
    }
    Ok(bytes)
}

#[tauri::command(async)]
fn create_score(
    state: State<'_, BackingState>,
    library: State<'_, Mutex<Library>>,
) -> Result<ImportedScore, String> {
    store_import(
        PracticePack {
            score: Score::new_lyric_score(),
            audio: None,
            backing: None,
        },
        &library,
        &state,
    )
}

#[tauri::command(async)]
fn edit_score_details(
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

#[tauri::command(async)]
fn import_score(
    request: Request<'_>,
    state: State<'_, BackingState>,
    library: State<'_, Mutex<Library>>,
) -> Result<ImportedScore, String> {
    let bytes = upload(&request, MAX_IMPORT_BYTES)?;
    let pack = if bytes.starts_with(b"PK") {
        PracticePack::read(Cursor::new(bytes)).map_err(|error| error.to_string())?
    } else {
        PracticePack {
            score: decode_json(bytes).map_err(|error| error.to_string())?,
            audio: None,
            backing: None,
        }
    };
    store_import(pack, &library, &state)
}

#[tauri::command(async)]
fn theory_chord_shapes(name: &str, tuning: [u8; 6]) -> Vec<[Option<u8>; 6]> {
    stringnote_score::chord_fingerings(name, tuning)
}

#[tauri::command]
fn theory_identify_chord(notes: Vec<u8>) -> Vec<String> {
    stringnote_score::identify_chord(&notes)
}

#[tauri::command(async)]
fn ai_arrangement_source(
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
fn append_ai_score(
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
fn import_lyrics(
    request: Request<'_>,
    state: State<'_, BackingState>,
    library: State<'_, Mutex<Library>>,
) -> Result<ImportedScore, String> {
    let payload = upload(&request, MAX_LYRIC_BYTES + 1024)?;
    let separator = payload
        .iter()
        .position(|&byte| byte == 0)
        .ok_or("歌词导入请求缺少标题。")?;
    let title = std::str::from_utf8(&payload[..separator]).map_err(|error| error.to_string())?;
    let score = Score::import_lyrics(&payload[separator + 1..], title)
        .map_err(|error| error.to_string())?;
    store_import(
        PracticePack {
            score,
            audio: None,
            backing: None,
        },
        &library,
        &state,
    )
}

fn store_import(
    pack: PracticePack,
    library: &Mutex<Library>,
    backing: &BackingState,
) -> Result<ImportedScore, String> {
    let entry = library
        .lock()
        .map_err(|error| error.to_string())?
        .import(pack)
        .map_err(|error| error.to_string())?;
    activate(entry, backing)
}

#[tauri::command(async)]
fn attach_backing(
    request: Request<'_>,
    state: State<'_, BackingState>,
    library: State<'_, Mutex<Library>>,
) -> Result<ImportedScore, String> {
    let header = |name| {
        request
            .headers()
            .get(name)
            .and_then(|value| value.to_str().ok())
            .ok_or("伴奏导入请求缺少曲谱信息。")
    };
    let id = header("x-score-id")?;
    let revision = header("x-score-revision")?
        .parse()
        .map_err(|_| "曲谱版本无效。")?;
    let payload = upload(&request, MAX_IMPORT_BYTES + 1024)?;
    let separator = payload
        .iter()
        .take(1024)
        .position(|&byte| byte == 0)
        .ok_or("伴奏导入请求缺少文件名。")?;
    let filename = std::str::from_utf8(&payload[..separator]).map_err(|error| error.to_string())?;
    let audio = &payload[separator + 1..];
    if audio.is_empty() || audio.len() > MAX_IMPORT_BYTES {
        return Err("请选择 64 MiB 以内的非空音频。".into());
    }
    stringnote_audio::Track::decode(Arc::from(audio))?;
    let mut library = library.lock().map_err(|error| error.to_string())?;
    let entry = library
        .attach_backing(id, revision, filename, audio.to_vec())
        .map_err(|error| error.to_string())?;
    activate(entry, &state)
}

#[tauri::command(async)]
fn save_practice_settings(
    state: State<'_, BackingState>,
    library: State<'_, Mutex<Library>>,
    id: &str,
    revision: i64,
    bpm: i32,
    sync_offset: f64,
    loop_range: Option<(f64, f64)>,
) -> Result<(i64, BackingInfo), String> {
    let mut library = library.lock().map_err(|error| error.to_string())?;
    if let Some((_, end)) = loop_range {
        state.validate_loop_end(end)?;
    }
    library
        .save_practice_settings(id, revision, bpm, sync_offset, loop_range)
        .map(|(revision, metadata)| (revision, metadata.into()))
        .map_err(|error| error.to_string())
}

#[tauri::command(async)]
fn move_chord(
    library: State<'_, Mutex<Library>>,
    id: &str,
    revision: i64,
    line_index: usize,
    chord_index: usize,
    position: i32,
    before_char: bool,
) -> Result<ScoreState, String> {
    library
        .lock()
        .map_err(|error| error.to_string())?
        .edit(id, revision, |score| {
            let line = score.lines.get_mut(line_index).ok_or("歌词行不存在。")?;
            if !line.move_chord(chord_index, position, before_char) {
                return Err("和弦或字位无效。");
            }
            Ok(())
        })
        .map_err(|error| error.to_string())
}

#[tauri::command(async)]
fn edit_chord(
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
fn edit_lyric(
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
fn edit_lyric_structure(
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
fn start_tab_preview(
    library: State<'_, Mutex<Library>>,
    state: State<'_, BackingState>,
    id: &str,
    revision: i64,
    section: usize,
    bpm: i32,
    tone: Option<String>,
) -> Result<(), String> {
    let tone = backing::guitar_tone(tone.as_deref().unwrap_or("steel"))?;
    let json = library
        .lock()
        .map_err(|error| error.to_string())?
        .export_score(id, revision)
        .map_err(|error| error.to_string())?;
    let score: Score = decode_json(json.as_bytes()).map_err(|error| error.to_string())?;
    state.start_tab_preview(score.tab_preview(section)?, bpm, tone)
}

#[tauri::command(async)]
fn edit_tab(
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
fn transpose_score(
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
fn move_score_history(
    library: State<'_, Mutex<Library>>,
    id: &str,
    revision: i64,
    action: HistoryAction,
) -> Result<ScoreState, String> {
    library
        .lock()
        .map_err(|error| error.to_string())?
        .move_history(id, revision, action)
        .map_err(|error| error.to_string())
}

#[tauri::command(async)]
fn export_practice_pack(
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
fn export_score(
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
fn set_score_favorite(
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

#[tauri::command(async)]
fn list_library_categories(library: State<'_, Mutex<Library>>) -> Result<Vec<String>, String> {
    library
        .lock()
        .map_err(|error| error.to_string())?
        .categories()
        .map_err(|error| error.to_string())
}

#[tauri::command(async)]
fn search_library(
    library: State<'_, Mutex<Library>>,
    query: &str,
    favorites_only: Option<bool>,
    category: Option<&str>,
) -> Result<Vec<Summary>, String> {
    library
        .lock()
        .map_err(|error| error.to_string())?
        .search_filtered(query, favorites_only.unwrap_or(false), category)
        .map_err(|error| error.to_string())
}

#[tauri::command(async)]
fn open_library_score(
    library: State<'_, Mutex<Library>>,
    state: State<'_, BackingState>,
    id: &str,
) -> Result<ImportedScore, String> {
    let entry = library
        .lock()
        .map_err(|error| error.to_string())?
        .load_for_playback(id)
        .map_err(|error| error.to_string())?;
    activate(entry, &state)
}

#[tauri::command(async)]
fn import_legacy_library(
    library: State<'_, Mutex<Library>>,
    request: Request<'_>,
) -> Result<LegacyImport, String> {
    let bytes = upload(&request, 128 * 1024 * 1024)?;
    library
        .lock()
        .map_err(|error| error.to_string())?
        .import_legacy_snapshot(bytes)
        .map_err(|error| error.to_string())
}

#[tauri::command(async)]
fn export_library_backup(
    library: State<'_, Mutex<Library>>,
) -> Result<tauri::ipc::Response, String> {
    let bytes = library
        .lock()
        .map_err(|error| error.to_string())?
        .export_backup()
        .map_err(|error| error.to_string())?;
    Ok(tauri::ipc::Response::new(bytes))
}

#[tauri::command(async)]
fn restore_library_backup(
    library: State<'_, Mutex<Library>>,
    state: State<'_, BackingState>,
    request: Request<'_>,
) -> Result<BackupSummary, String> {
    let bytes = upload(&request, 512 * 1024 * 1024)?;
    let summary = library
        .lock()
        .map_err(|error| error.to_string())?
        .restore_backup(bytes)
        .map_err(|error| error.to_string())?;
    let _ = state.replace(None, None);
    Ok(summary)
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .manage(BackingState::default())
        .setup(|app| {
            let directory = match std::env::var_os("XIANPU_TAURI_DATA_DIR") {
                Some(path) => PathBuf::from(path),
                None => app.path().app_data_dir()?,
            };
            let library = Library::open(&directory).map_err(std::io::Error::other)?;
            app.manage(Mutex::new(library));
            Ok(())
        })
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_fs::init())
        .invoke_handler(tauri::generate_handler![
            import_score,
            append_ai_score,
            ai_arrangement_source,
            theory_chord_shapes,
            theory_identify_chord,
            create_score,
            edit_score_details,
            import_lyrics,
            attach_backing,
            save_practice_settings,
            move_chord,
            edit_chord,
            edit_lyric,
            edit_lyric_structure,
            edit_tab,
            start_tab_preview,
            backing::stop_tab_preview,
            backing::tab_preview_finished,
            backing::start_metronome,
            backing::stop_metronome,
            backing::set_metronome_volume,
            transpose_score,
            move_score_history,
            export_score,
            export_practice_pack,
            search_library,
            list_library_categories,
            set_score_favorite,
            open_library_score,
            import_legacy_library,
            export_library_backup,
            restore_library_backup,
            print_pdf::render_pdf,
            backing::start_backing,
            backing::set_backing_volume,
            backing::pause_backing,
            backing::stop_backing,
            backing::seek_backing,
            backing::backing_position
        ])
        .run(tauri::generate_context!())
        .expect("could not start StringNote");
}
