use crate::{
    BackingState, ImportedScore, Library, MAX_IMPORT_BYTES, Mutex,
    backing::coordinator::InterruptionKind,
};
use serde::{Deserialize, Serialize, de::DeserializeOwned};
use serde_json::json;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{Duration, Instant};
use super::AndroidAudioPause;
use tauri::{AppHandle, Emitter, Manager, State, Wry, ipc::Channel, plugin::{Builder, PluginHandle}};

#[derive(Default)]
struct BackgroundWatch(AtomicU64);

fn handle_interruption(app: &AppHandle, kind: InterruptionKind) -> Result<AndroidAudioPause, String> {
    let outcome = app.state::<BackingState>().apply_android_interruption(app, kind)?;
    if !outcome.keep_backing && !outcome.resumable {
        app.state::<BackgroundWatch>().0.store(0, Ordering::Release);
    }
    Ok(AndroidAudioPause {
        position: outcome.position,
        keep_backing: outcome.keep_backing,
        reason: outcome.reason,
        resumable: outcome.resumable,
    })
}

fn stop_lan_on_background(app: &AppHandle) {
    let handle = app.clone();
    // Stopping advertisement may wait briefly for a multicast goodbye. Never
    // wait for that on Android's native lifecycle callback thread.
    drop(tauri::async_runtime::spawn_blocking(move || {
        if let Some(nearby) = handle.try_state::<crate::lan_nearby_commands::NearbyCommands>() {
            nearby.stop();
        }
        if let Some(lan) = handle.try_state::<crate::lan_commands::LanCommands>() {
            lan.stop();
        }
    }));
}

pub(super) fn visibility_pause(app: &AppHandle) -> Result<AndroidAudioPause, String> {
    stop_lan_on_background(app);
    let kind = if granted(app, "backgroundActive").unwrap_or(false) {
        InterruptionKind::BackgroundKeep
    } else {
        InterruptionKind::BackgroundStop
    };
    handle_interruption(app, kind)
}

pub(crate) fn plugins(builder: tauri::Builder<Wry>) -> tauri::Builder<Wry> {
    builder.plugin(Builder::<Wry, ()>::new("android-practice")
        .setup(|app, api| {
            app.manage(BackgroundWatch::default());
            app.manage(api.register_android_plugin("app.stringnote.desktop", "PracticePlugin")?);
            Ok(())
        }).build())
}

fn call<T: DeserializeOwned>(app: &AppHandle, command: &str, args: impl Serialize) -> Result<T, String> {
    app.state::<PluginHandle<Wry>>().run_mobile_plugin(command, args).map_err(|error| error.to_string())
}

pub(super) fn update_manifest(app: &AppHandle) -> Result<serde_json::Value, String> {
    call(app, "updateManifest", json!({}))
}

pub(super) fn open_update(app: &AppHandle, version: String, android_only: bool) -> Result<(), String> {
    call(app, "openUpdate", json!({ "version": version, "androidOnly": android_only }))
}

pub(crate) fn attach_bridge(app: &AppHandle) -> Result<(), String> {
    let target = app.clone();
    let handler = Channel::<serde_json::Value>::new(move |message| {
        let value = message.deserialize::<serde_json::Value>()?;
        match value.get("kind").and_then(|v| v.as_str()) {
            Some("incoming") => { let _ = target.emit("stringnote-android-incoming", ()); }
            Some("focus-gain") => {
                let app_handle = target.clone();
                tauri::async_runtime::spawn_blocking(move || {
                    if let Ok(Some(resumed)) = app_handle.state::<BackingState>().handle_android_focus_gain() {
                        let _ = app_handle.emit("stringnote-android-audio-resumed", resumed);
                    }
                });
            }
            Some(kind) => {
                if let Some(interruption) = InterruptionKind::from_android_event(kind) {
                    if matches!(
                        interruption,
                        InterruptionKind::BackgroundStop | InterruptionKind::BackgroundKeep
                    ) {
                        stop_lan_on_background(&target);
                    }
                    let app_handle = target.clone();
                    tauri::async_runtime::spawn_blocking(move || {
                        if let Ok(state) = handle_interruption(&app_handle, interruption) {
                            let _ = app_handle.emit("stringnote-android-audio-paused", state);
                        }
                    });
                }
            }
            None => {}
        }
        Ok(())
    });
    call(app, "bridge", json!({ "handler": handler }))
}

pub(crate) fn peek(app: &AppHandle) -> Result<super::AndroidIncoming, String> {
    call(app, "peek", json!({}))
}

pub(crate) fn consume(app: &AppHandle, token: &str, accept: bool,
    activation_seq: Option<u64>,
    backing: &State<'_, BackingState>, library: &State<'_, Mutex<Library>>,
) -> Result<Option<ImportedScore>, String> {
    use std::io::Read;
    #[derive(Deserialize)]
    struct Response { file: Option<String> }
    let response: Response = call(app, "consume", json!({ "token": token, "accept": accept }))?;
    let Some(name) = response.file else { return Ok(None); };
    if name.len() != 36 || name != token || !name.bytes().all(|b| b.is_ascii_hexdigit() || b == b'-') {
        return Err("练琴包读取结果无效。".into());
    }
    let import_dir = app.path().app_cache_dir().map_err(|e| e.to_string())?
        .join("stringnote-import");
    if let Ok(entries) = std::fs::read_dir(&import_dir) {
        for item in entries.flatten() {
            let old = item.metadata().ok().and_then(|m| m.modified().ok()).and_then(|v| v.elapsed().ok())
                .is_some_and(|age| age.as_secs() >= 24 * 3600);
            if old && item.file_name().to_str() != Some(name.as_str()) && item.file_type().is_ok_and(|f| f.is_file()) {
                let _ = std::fs::remove_file(item.path());
            }
        }
    }
    let path = import_dir.join(name);
    let mut bytes = Vec::new();
    let result = std::fs::File::open(&path).and_then(|file| {
        file.take(MAX_IMPORT_BYTES as u64 + 1).read_to_end(&mut bytes)
    });
    let _ = std::fs::remove_file(&path);
    result.map_err(|e| e.to_string())?;
    if bytes.len() > MAX_IMPORT_BYTES || !bytes.starts_with(b"PK") {
        return Err("请选择 64 MiB 以内的弦笺练琴包。".into());
    }
    crate::store_import_with_seq(
        crate::decode_imported_score(&bytes)?,
        library,
        backing,
        activation_seq,
    )
    .map(Some)
}

pub(crate) fn share(app: &AppHandle, library: &State<'_, Mutex<Library>>, id: &str, revision: i64) -> Result<(), String> {
    let entry = crate::commands::load_practice_pack_for_export(library, id, revision)?;
    let title: String = entry.pack.score.title.chars().map(|c| if c.is_control() || r#"<>:"/\|?*"#.contains(c) { '_' } else { c })
        .take(45).collect();
    let title = title.trim_matches(|c: char| c.is_whitespace() || c == '.');
    let filename = format!("{}.xianpu.zip", if title.is_empty() { "弦笺练琴包" } else { title });
    let root = app.path().app_cache_dir().map_err(|e| e.to_string())?.join("stringnote-share");
    std::fs::create_dir_all(&root).map_err(|e| e.to_string())?;
    if let Ok(entries) = std::fs::read_dir(&root) {
        for item in entries.flatten() {
            let old = item.metadata().ok().and_then(|m| m.modified().ok()).and_then(|v| v.elapsed().ok())
                .is_some_and(|age| age.as_secs() >= 24 * 3600);
            if old && item.file_type().is_ok_and(|f| f.is_dir()) {
                let _ = std::fs::remove_dir_all(item.path());
            }
        }
    }
    let stamp = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_err(|e| e.to_string())?.as_nanos();
    let directory = stamp.to_string();
    let dir = root.join(&directory);
    std::fs::create_dir(&dir).map_err(|e| e.to_string())?;
    let result = (|| -> Result<(), String> {
        let bytes = entry.pack.into_archive().map_err(|e| e.to_string())?;
        let file = dir.join(&filename);
        std::fs::write(&file, bytes).map_err(|e| e.to_string())?;
        call(app, "sharePack", json!({ "directory": directory, "filename": filename }))
    })();
    if result.is_err() {
        let _ = std::fs::remove_dir_all(&dir);
    }
    result
}

pub(crate) fn granted(app: &AppHandle, command: &str) -> Result<bool, String> {
    #[derive(Deserialize)]
    struct ResultValue { granted: bool }
    call::<ResultValue>(app, command, json!({})).map(|r| r.granted)
}

pub(super) fn scan_code(app: &AppHandle, command: &str) -> Result<Option<String>, String> {
    #[derive(Deserialize)]
    struct Response { code: Option<String> }
    call::<Response>(app, command, json!({})).map(|r| r.code)
}

pub(super) fn set_multicast(app: &AppHandle, active: bool) -> Result<bool, String> {
    #[derive(Deserialize)]
    struct ResultValue { granted: bool }
    call::<ResultValue>(app, "localMulticast", json!({ "active": active })).map(|r| r.granted)
}

pub(super) fn acquire_audio(app: &AppHandle, title: Option<String>) -> Result<bool, String> {
    #[derive(Deserialize)]
    struct Focus { granted: bool, session: u64 }
    let focus: Focus = call(app, "acquireFocus", json!({ "backgroundTitle": title }))?;
    if focus.granted && focus.session != 0 {
        let handle = app.clone();
        let id = focus.session;
        app.state::<BackgroundWatch>().0.store(id, Ordering::Release);
        // WebView timers can be suspended with the screen off.
        std::thread::spawn(move || {
            let watch = handle.state::<BackgroundWatch>();
            let start = Instant::now();
            let mut had_player = false;
            let mut empty_ticks = 0;
            loop {
                std::thread::sleep(Duration::from_millis(400));
                if watch.0.load(Ordering::Acquire) != id { break; }
                match handle.state::<BackingState>().backing_finished() {
                    Some(false) => { had_player = true; empty_ticks = 0; }
                    _ if had_player => empty_ticks += 1,
                    _ => {}
                }
                if empty_ticks >= 2 || (!had_player && start.elapsed() >= Duration::from_secs(30)) {
                    if watch.0.compare_exchange(id, 0, Ordering::AcqRel, Ordering::Acquire).is_ok() {
                        let _ = call::<()>(&handle, "finishBackground", json!({ "session": id, "timedOut": !had_player }));
                    }
                    break;
                }
            }
        });
    }
    Ok(focus.granted)
}

pub(crate) fn release_audio(app: &AppHandle, background_only: bool) -> Result<(), String> {
    app.state::<BackgroundWatch>().0.store(0, Ordering::Release);
    call(app, if background_only { "endBackground" } else { "releaseAudio" }, json!({}))
}

pub(crate) fn clipboard(app: &AppHandle) -> Result<super::AndroidClipboard, String> {
    call(app, "readClipboard", json!({}))
}

pub(crate) fn set_system_bars(app: &AppHandle, dark: bool) -> Result<(), String> {
    call(app, "setSystemBars", json!({ "dark": dark }))
}
