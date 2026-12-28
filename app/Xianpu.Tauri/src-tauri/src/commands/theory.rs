use super::{split_nul_framed_payload, upload, with_library};
use serde::{Deserialize, Serialize};
use std::sync::Mutex;
use stringnote_library::{
    Library, LibraryCustomChord, NotebookCard, read_verified_real_song_audio,
};
use tauri::{State, ipc::Request};

#[tauri::command(async)]
pub(crate) fn theory_chord_shapes(
    name: &str,
    tuning: [u8; 6],
    shape_id: Option<&str>,
) -> Vec<[Option<u8>; 6]> {
    if tuning == [40, 45, 50, 55, 59, 64]
        && let Some(shape) =
            shape_id.and_then(|id| stringnote_score::saved_chord_fingering(name, id))
    {
        return vec![shape];
    }
    stringnote_score::chord_fingerings(name, tuning)
}

#[tauri::command]
pub(crate) fn theory_identify_chord(notes: Vec<u8>) -> Vec<String> {
    stringnote_score::identify_chord(&notes)
}

#[tauri::command(async)]
pub(crate) fn score_chord_voicings(
    names: Vec<String>,
) -> std::collections::BTreeMap<String, Vec<stringnote_score::ChordVoicing>> {
    names
        .into_iter()
        .map(|name| {
            let choices = stringnote_score::score_chord_voicings(&name);
            (name, choices)
        })
        .collect()
}

#[derive(Deserialize)]
struct DeckLibraryUpload {
    filename: String,
    #[serde(default)]
    mime: String,
    added: i64,
    #[serde(default)]
    settings: stringnote_library::RealSongSettings,
}

#[derive(Serialize)]
pub(crate) struct DeckLibraryResult {
    id: String,
    added: bool,
}

#[tauri::command(async)]
pub(crate) fn add_real_song_track(
    request: Request<'_>,
    library: State<'_, Mutex<Library>>,
) -> Result<DeckLibraryResult, String> {
    const HEADER_LIMIT: usize = 65_536;
    let payload = upload(&request, stringnote_library::MAX_DECK_AUDIO_BYTES + HEADER_LIMIT)?;
    let (header_bytes, audio) =
        split_nul_framed_payload(&payload, Some(HEADER_LIMIT), "真歌请求缺少曲目信息。")?;
    let header: DeckLibraryUpload =
        serde_json::from_slice(header_bytes).map_err(|error| error.to_string())?;
    let (id, added) = with_library(&library, |lib| {
        lib.add_real_song_track(
            &header.filename,
            &header.mime,
            header.added,
            header.settings,
            audio,
        )
    })?;
    Ok(DeckLibraryResult { id, added })
}

#[tauri::command(async)]
pub(crate) fn list_real_song_tracks(
    library: State<'_, Mutex<Library>>,
) -> Result<Vec<stringnote_library::RealSongTrack>, String> {
    Ok(with_library(&library, |lib| lib.real_song_tracks())?)
}

#[tauri::command(async)]
pub(crate) fn read_real_song_audio(
    id: &str,
    library: State<'_, Mutex<Library>>,
) -> Result<tauri::ipc::Response, String> {
    // Resolve asset path & expected size under a short Library lock, then read and
    // verify SHA-256 from disk outside Mutex<Library>.
    let (path, size) = with_library(&library, |lib| lib.real_song_audio_ref(id))?;
    let bytes = read_verified_real_song_audio(&path, id, size).map_err(|error| error.to_string())?;
    Ok(tauri::ipc::Response::new(bytes))
}

#[tauri::command(async)]
pub(crate) fn store_real_song_settings(
    id: &str,
    settings: stringnote_library::RealSongSettings,
    library: State<'_, Mutex<Library>>,
) -> Result<(), String> {
    Ok(with_library(&library, |lib| {
        lib.store_real_song_settings(id, settings)
    })?)
}

#[tauri::command(async)]
pub(crate) fn remove_real_song_track(
    id: &str,
    library: State<'_, Mutex<Library>>,
) -> Result<(), String> {
    Ok(with_library(&library, |lib| lib.remove_real_song_track(id))?)
}

#[tauri::command(async)]
pub(crate) fn load_drill_progress(
    library: State<'_, Mutex<Library>>,
) -> Result<stringnote_library::DrillProgress, String> {
    Ok(with_library(&library, |lib| lib.drill_progress())?)
}

#[tauri::command(async)]
pub(crate) fn merge_drill_progress(
    library: State<'_, Mutex<Library>>,
    progress: stringnote_library::DrillProgress,
) -> Result<stringnote_library::DrillProgress, String> {
    Ok(with_library(&library, |lib| lib.merge_drill_progress(progress))?)
}

#[tauri::command(async)]
pub(crate) fn load_theory_notebook(
    library: State<'_, Mutex<Library>>,
) -> Result<Vec<NotebookCard>, String> {
    Ok(with_library(&library, |lib| lib.theory_notebook())?)
}

#[tauri::command(async)]
pub(crate) fn save_theory_notebook(
    library: State<'_, Mutex<Library>>,
    cards: Vec<NotebookCard>,
) -> Result<(), String> {
    Ok(with_library(&library, |lib| lib.save_theory_notebook(&cards))?)
}

#[tauri::command(async)]
pub(crate) fn merge_theory_notebook(
    library: State<'_, Mutex<Library>>,
    cards: Vec<NotebookCard>,
) -> Result<Vec<NotebookCard>, String> {
    Ok(with_library(&library, |lib| lib.merge_theory_notebook(cards))?)
}

#[tauri::command(async)]
pub(crate) fn list_library_custom_chords(
    library: State<'_, Mutex<Library>>,
) -> Result<Vec<LibraryCustomChord>, String> {
    Ok(with_library(&library, |lib| lib.custom_chords())?)
}

#[tauri::command(async)]
pub(crate) fn save_library_custom_chord(
    library: State<'_, Mutex<Library>>,
    entry: LibraryCustomChord,
) -> Result<Vec<LibraryCustomChord>, String> {
    Ok(with_library(&library, |lib| lib.upsert_custom_chord(entry))?)
}

#[tauri::command(async)]
pub(crate) fn save_library_fingering_suggestion(
    library: State<'_, Mutex<Library>>,
    entry: LibraryCustomChord,
) -> Result<Vec<LibraryCustomChord>, String> {
    Ok(with_library(&library, |lib| {
        lib.add_custom_fingering_suggestion(entry)
    })?)
}

#[tauri::command(async)]
pub(crate) fn remove_library_custom_chord(
    library: State<'_, Mutex<Library>>,
    key: String,
    name: String,
) -> Result<Vec<LibraryCustomChord>, String> {
    Ok(with_library(&library, |lib| lib.remove_custom_chord(&key, &name))?)
}
