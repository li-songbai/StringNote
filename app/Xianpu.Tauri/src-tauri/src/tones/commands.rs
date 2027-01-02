use super::{
    pack::{
        MAX_RECIPE_BYTES, MAX_TONE_PACK_BYTES, ToneImportOutcome, export_pack_bytes,
        export_pack_spec, export_recipe_json, export_recipe_spec, import_pack_bytes,
        import_recipe_bytes,
    },
    store::{DeleteAssetResult, ToneAssetMeta, ToneCatalog, ToneStore, read_file_limited},
    studio::{StudioSessionKey, ToneStudioState, template_steps},
};
use crate::backing::BackingState;
use serde::Deserialize;
use std::{
    fs,
    path::Path,
    sync::{Arc, Mutex},
};
use stringnote_audio::{
    AbMode, CustomSoundFont, MAX_CUSTOM_SOUNDFONT_BYTES, MAX_IR_BYTES, MAX_NAM_BYTES,
    Sf2PresetInfo, TonePresetSpec, inspect_soundfont,
};
use stringnote_library::Library;
use tauri::{AppHandle, Emitter, State, ipc::Request};

const MAX_UPLOAD_HEADER: usize = 2048;

fn split_named_upload<'a>(
    payload: &'a [u8],
    max_body: usize,
    label: &str,
) -> Result<(&'a str, &'a [u8]), String> {
    let sep = payload
        .iter()
        .take(MAX_UPLOAD_HEADER)
        .position(|&b| b == 0)
        .ok_or_else(|| format!("请选择有效的{label}文件。"))?;
    let filename = std::str::from_utf8(&payload[..sep]).map_err(|_| "文件名不是有效文本。")?;
    let bytes = &payload[sep + 1..];
    if bytes.is_empty() || bytes.len() > max_body {
        return Err(format!("{label}文件为空或超过体积限制。"));
    }
    Ok((filename, bytes))
}

#[tauri::command]
pub fn tone_catalog(store: State<'_, ToneStore>) -> Result<ToneCatalog, String> {
    store.catalog()
}

#[tauri::command(async)]
pub fn tone_save_preset(
    store: State<'_, ToneStore>,
    preset: TonePresetSpec,
) -> Result<TonePresetSpec, String> {
    store.save_preset(preset)
}

#[tauri::command(async)]
pub fn tone_delete_preset(store: State<'_, ToneStore>, preset_id: String) -> Result<(), String> {
    store.delete_preset(&preset_id)
}

#[tauri::command]
pub fn tone_toggle_favorite(
    store: State<'_, ToneStore>,
    preset_id: String,
    favorite: bool,
) -> Result<bool, String> {
    store.toggle_favorite(&preset_id, favorite)
}

#[tauri::command]
pub fn tone_set_category_default(
    store: State<'_, ToneStore>,
    category: String,
    preset_id: Option<String>,
) -> Result<(), String> {
    store.set_category_default(&category, preset_id)
}

fn inspect_sf2_bytes(bytes: &[u8]) -> Result<Vec<Sf2PresetInfo>, String> {
    let parsed = CustomSoundFont::parse(bytes)?;
    Ok(inspect_soundfont(parsed.as_soundfont()))
}

#[tauri::command(async)]
pub fn tone_inspect_sf2_path(
    window: tauri::WebviewWindow,
    path: String,
) -> Result<Vec<Sf2PresetInfo>, String> {
    let p = Path::new(&path);
    if !p.is_absolute() || !p.extension().is_some_and(|e| e.eq_ignore_ascii_case("sf2")) {
        return Err("请选择 .sf2 音色文件。".into());
    }
    crate::check_dialog_path(&window, p, "请先通过系统文件选择器选择 .sf2 文件。")?;
    let bytes = read_file_limited(p, MAX_CUSTOM_SOUNDFONT_BYTES, "SF2")?;
    inspect_sf2_bytes(&bytes)
}

#[tauri::command(async)]
pub fn tone_inspect_sf2_asset(
    store: State<'_, ToneStore>,
    asset_id: String,
) -> Result<Vec<Sf2PresetInfo>, String> {
    let sf2 = if asset_id.starts_with("builtin:") {
        stringnote_audio::builtin_soundfont(&asset_id)?
    } else {
        store.load_sf2_asset(&asset_id)?
    };
    Ok(inspect_soundfont(&sf2))
}

#[tauri::command(async)]
pub fn tone_import_sf2_path(
    window: tauri::WebviewWindow,
    store: State<'_, ToneStore>,
    path: String,
) -> Result<(ToneAssetMeta, Vec<Sf2PresetInfo>), String> {
    let p = Path::new(&path);
    if !p.is_absolute() || !p.extension().is_some_and(|e| e.eq_ignore_ascii_case("sf2")) {
        return Err("请选择 .sf2 音色文件。".into());
    }
    crate::check_dialog_path(&window, p, "请先通过系统文件选择器选择 .sf2 文件。")?;
    let filename = p.file_name().unwrap_or_default().to_string_lossy();
    let bytes = read_file_limited(p, MAX_CUSTOM_SOUNDFONT_BYTES, "SF2")?;
    let presets = inspect_sf2_bytes(&bytes)?;
    let meta = store.import_sf2_bytes(&filename, &bytes)?;
    Ok((meta, presets))
}

#[tauri::command(async)]
pub fn tone_import_sf2_upload(
    store: State<'_, ToneStore>,
    request: Request<'_>,
) -> Result<(ToneAssetMeta, Vec<Sf2PresetInfo>), String> {
    let payload = crate::upload(&request, MAX_CUSTOM_SOUNDFONT_BYTES + MAX_UPLOAD_HEADER)?;
    let (filename, bytes) = split_named_upload(&payload, MAX_CUSTOM_SOUNDFONT_BYTES, "SF2")?;
    let presets = inspect_sf2_bytes(bytes)?;
    let meta = store.import_sf2_bytes(filename, bytes)?;
    Ok((meta, presets))
}

#[tauri::command(async)]
pub fn tone_import_ir_path(
    window: tauri::WebviewWindow,
    store: State<'_, ToneStore>,
    path: String,
) -> Result<ToneAssetMeta, String> {
    let p = Path::new(&path);
    if !p.is_absolute() || !p.extension().is_some_and(|e| e.eq_ignore_ascii_case("wav")) {
        return Err("请选择 .wav 格式的箱体或琴体 IR 文件。".into());
    }
    crate::check_dialog_path(&window, p, "请先通过系统文件选择器选择 .wav IR 文件。")?;
    let filename = p.file_name().unwrap_or_default().to_string_lossy();
    let bytes = read_file_limited(p, MAX_IR_BYTES, "IR")?;
    store.import_ir_bytes(&filename, &bytes)
}

#[tauri::command(async)]
pub fn tone_import_ir_upload(
    store: State<'_, ToneStore>,
    request: Request<'_>,
) -> Result<ToneAssetMeta, String> {
    let payload = crate::upload(&request, MAX_IR_BYTES + MAX_UPLOAD_HEADER)?;
    let (filename, bytes) = split_named_upload(&payload, MAX_IR_BYTES, "IR")?;
    store.import_ir_bytes(filename, bytes)
}

#[tauri::command(async)]
pub fn tone_import_nam_path(
    window: tauri::WebviewWindow,
    store: State<'_, ToneStore>,
    path: String,
) -> Result<ToneAssetMeta, String> {
    let p = Path::new(&path);
    if !p.is_absolute() || !p.extension().is_some_and(|e| e.eq_ignore_ascii_case("nam")) {
        return Err("请选择 .nam 格式的神经网络音箱模型文件。".into());
    }
    crate::check_dialog_path(&window, p, "请先通过系统文件选择器选择 .nam 文件。")?;
    let filename = p.file_name().unwrap_or_default().to_string_lossy();
    let bytes = read_file_limited(p, MAX_NAM_BYTES, "NAM")?;
    store.import_nam_bytes(&filename, &bytes)
}

#[tauri::command(async)]
pub fn tone_import_nam_upload(
    store: State<'_, ToneStore>,
    request: Request<'_>,
) -> Result<ToneAssetMeta, String> {
    let payload = crate::upload(&request, MAX_NAM_BYTES + MAX_UPLOAD_HEADER)?;
    let (filename, bytes) = split_named_upload(&payload, MAX_NAM_BYTES, "NAM")?;
    store.import_nam_bytes(filename, bytes)
}

#[tauri::command(async)]
pub fn tone_delete_asset(
    store: State<'_, ToneStore>,
    asset_id: String,
    rebind_to_builtin: bool,
) -> Result<DeleteAssetResult, String> {
    store.delete_asset(&asset_id, rebind_to_builtin)
}

#[tauri::command]
pub fn tone_export_recipe(
    store: State<'_, ToneStore>,
    preset_id: String,
    preset: Option<TonePresetSpec>,
) -> Result<String, String> {
    match preset {
        Some(spec) => export_recipe_spec(&spec),
        None => export_recipe_json(&store, &preset_id),
    }
}

#[tauri::command(async)]
pub fn tone_import_recipe_text(
    store: State<'_, ToneStore>,
    json: String,
) -> Result<ToneImportOutcome, String> {
    if json.len() > MAX_RECIPE_BYTES {
        return Err("音色配方文本超过 256 KiB 限制。".into());
    }
    import_recipe_bytes(&store, json.as_bytes())
}

#[tauri::command(async)]
pub fn tone_export_pack_path(
    window: tauri::WebviewWindow,
    store: State<'_, ToneStore>,
    preset_id: String,
    preset: Option<TonePresetSpec>,
    include_external_assets: bool,
    path: String,
) -> Result<usize, String> {
    let p = Path::new(&path);
    if !p.is_absolute() {
        return Err("请选择有效的保存路径。".into());
    }
    crate::check_dialog_path(&window, p, "请先通过系统文件对话框选择导出路径。")?;
    let bytes = match preset {
        Some(spec) => export_pack_spec(&store, &spec, include_external_assets)?,
        None => export_pack_bytes(&store, &preset_id, include_external_assets)?,
    };
    fs::write(p, &bytes).map_err(|e| e.to_string())?;
    Ok(bytes.len())
}

#[tauri::command(async)]
pub fn tone_export_pack_bytes(
    store: State<'_, ToneStore>,
    preset_id: String,
    preset: Option<TonePresetSpec>,
    include_external_assets: bool,
) -> Result<tauri::ipc::Response, String> {
    let bytes = match preset {
        Some(spec) => export_pack_spec(&store, &spec, include_external_assets)?,
        None => export_pack_bytes(&store, &preset_id, include_external_assets)?,
    };
    Ok(tauri::ipc::Response::new(bytes))
}

#[tauri::command(async)]
pub fn tone_import_pack_path(
    window: tauri::WebviewWindow,
    store: State<'_, ToneStore>,
    path: String,
) -> Result<ToneImportOutcome, String> {
    let p = Path::new(&path);
    if !p.is_absolute() {
        return Err("请选择有效的音色包文件。".into());
    }
    crate::check_dialog_path(&window, p, "请先通过系统文件选择器选择音色包。")?;
    let bytes = read_file_limited(p, MAX_TONE_PACK_BYTES, "音色包")?;
    if p.extension().is_some_and(|e| e.eq_ignore_ascii_case("json")) {
        import_recipe_bytes(&store, &bytes)
    } else {
        import_pack_bytes(&store, &bytes)
    }
}

#[tauri::command(async)]
pub fn tone_import_pack_upload(
    store: State<'_, ToneStore>,
    request: Request<'_>,
) -> Result<ToneImportOutcome, String> {
    let payload = crate::upload(&request, MAX_TONE_PACK_BYTES + MAX_UPLOAD_HEADER)?;
    let (filename, bytes) = split_named_upload(&payload, MAX_TONE_PACK_BYTES, "音色包")?;
    if Path::new(filename).extension().is_some_and(|e| e.eq_ignore_ascii_case("json")) {
        import_recipe_bytes(&store, bytes)
    } else {
        import_pack_bytes(&store, bytes)
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ToneStudioStartRequest {
    pub template: String,
    pub score_id: Option<String>,
    pub revision: Option<i64>,
    pub section: Option<usize>,
    pub loop_bars: Option<[usize; 2]>,
    pub bpm: Option<f64>,
    pub baseline: TonePresetSpec,
    pub draft: TonePresetSpec,
    pub ab_mode: Option<AbMode>,
    pub session: Option<StudioSessionKey>,
}

#[tauri::command(async)]
pub fn tone_studio_start(
    app: AppHandle,
    library: State<'_, Mutex<Library>>,
    backing: State<'_, BackingState>,
    store: State<'_, ToneStore>,
    studio: State<'_, ToneStudioState>,
    request: ToneStudioStartRequest,
) -> Result<bool, String> {
    let steps_result: Result<(Vec<stringnote_score::TabPlaybackStep>, f64), String> =
        if request.template == "score"
            && let (Some(id), Some(rev), Some(section)) = (request.score_id, request.revision, request.section)
        {
            crate::commands::load_decoded_score(&library, &id, rev)
                .map_err(String::from)
                .and_then(|score| {
                    score
                        .tab_editor_preview(section, request.loop_bars)
                        .map_err(String::from)
                })
                .map(|steps| (steps, request.bpm.unwrap_or(96.0)))
        } else {
            let (steps, default_bpm) = template_steps(&request.template);
            Ok((steps, request.bpm.unwrap_or(default_bpm)))
        };
    let (steps, bpm) = match steps_result {
        Ok(pair) => pair,
        Err(err) => {
            // If score/step resolution fails mid-switch, stop any prior loop from the same controller.
            studio.stop_and_release_session(&backing, request.session.as_ref());
            return Err(err);
        }
    };
    let emit_app = app.clone();
    let (started, stopped_metro) = studio.start_loop_with_host_notify(
        &backing,
        &store,
        super::studio::StartStudioLoopParams {
            steps,
            bpm,
            baseline: request.baseline,
            draft: request.draft,
            ab_mode: request.ab_mode.unwrap_or(AbMode::DraftB),
            session: request.session,
        },
        Some(Arc::new(move |stopped| {
            let _ = emit_app.emit("stringnote-tone-studio-stopped", stopped);
        })),
    )?;
    if let Some(status) = stopped_metro {
        let _ = app.emit("stringnote-metronome-changed", status);
        crate::platform::sync_tray_tooltip(&app);
    }
    Ok(started)
}

#[tauri::command(async)]
pub fn tone_studio_update_dsp(
    store: State<'_, ToneStore>,
    studio: State<'_, ToneStudioState>,
    draft: TonePresetSpec,
    assets_changed: bool,
    draft_version: Option<u64>,
    session: Option<StudioSessionKey>,
) -> Result<(), String> {
    studio.update_dsp_live(&store, draft, assets_changed, draft_version, session.as_ref())
}

#[tauri::command(async)]
pub fn tone_studio_update_stage1(
    store: State<'_, ToneStore>,
    studio: State<'_, ToneStudioState>,
    draft: TonePresetSpec,
    draft_version: Option<u64>,
    session: Option<StudioSessionKey>,
) -> Result<(), String> {
    studio.update_stage1_live(&store, draft, draft_version, session.as_ref())
}

#[tauri::command]
pub fn tone_studio_set_ab(
    studio: State<'_, ToneStudioState>,
    mode: AbMode,
    session: Option<StudioSessionKey>,
) -> Result<bool, String> {
    studio.set_ab_mode(mode, session.as_ref())
}

#[tauri::command]
pub fn tone_studio_set_paused(
    studio: State<'_, ToneStudioState>,
    paused: bool,
    session: Option<StudioSessionKey>,
) -> Result<bool, String> {
    studio.set_paused(paused, session.as_ref())
}

#[tauri::command]
pub fn tone_studio_stop(
    backing: State<'_, BackingState>,
    studio: State<'_, ToneStudioState>,
    session: Option<StudioSessionKey>,
) -> Result<(), String> {
    studio.stop_and_release_session(&backing, session.as_ref());
    Ok(())
}
