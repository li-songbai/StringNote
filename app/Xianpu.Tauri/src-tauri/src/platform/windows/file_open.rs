use super::super::file_open::{OpenInbox, acceptable};
use std::{fs, io::{Read, Write}, path::{Path, PathBuf}, time::{Duration, SystemTime, UNIX_EPOCH}};
use tauri::{AppHandle, Emitter, Manager};

const MAX_REQUEST: u64 = 32_768;

struct PrimaryInstance {
    _lock: fs::File,
}

fn launch_files() -> Vec<PathBuf> {
    let cwd = std::env::current_dir().ok();
    std::env::args_os().skip(1).map(PathBuf::from).filter_map(|path| {
        let path = if path.is_absolute() { path } else { cwd.as_ref()?.join(path) };
        acceptable(&path).then_some(path)
    }).take(16).collect()
}

fn forward(directory: &Path, paths: &[PathBuf]) -> Result<(), String> {
    let mut fit: Vec<&PathBuf> = Vec::with_capacity(paths.len());
    for path in paths {
        if path.to_str().is_none() {
            continue;
        }
        fit.push(path);
        if serde_json::to_vec(&fit).is_ok_and(|bytes| bytes.len() as u64 > MAX_REQUEST) {
            fit.pop();
            break;
        }
    }
    let content = serde_json::to_vec(&fit).map_err(|error| error.to_string())?;
    if content.len() as u64 > MAX_REQUEST { return Err("打开请求过长。".into()); }
    let stamp = SystemTime::now().duration_since(UNIX_EPOCH).map_err(|error| error.to_string())?.as_nanos();
    let token = format!("{stamp}-{}", std::process::id());
    let temporary = directory.join(format!(".{token}.tmp"));
    let request = directory.join(format!("{token}.open"));
    let mut file = fs::OpenOptions::new().create_new(true).write(true).open(&temporary).map_err(|error| error.to_string())?;
    let result = (|| {
        file.write_all(&content)?;
        file.sync_all()?;
        drop(file);
        fs::rename(&temporary, &request)
    })();
    if let Err(error) = result { let _ = fs::remove_file(temporary); return Err(error.to_string()); }
    Ok(())
}

fn is_request_name(name: &str) -> bool {
    name.strip_suffix(".open").and_then(|bare| bare.split_once('-')).is_some_and(|(stamp, pid)| {
        !stamp.is_empty() && stamp.len() <= 24 && stamp.bytes().all(|byte| byte.is_ascii_digit())
            && !pid.is_empty() && pid.len() <= 10 && pid.bytes().all(|byte| byte.is_ascii_digit())
    })
}

fn drain(directory: &Path, on_request: impl Fn(Vec<PathBuf>)) {
    let Ok(entries) = fs::read_dir(directory) else { return; };
    for entry in entries.flatten().take(128) {
        let matches = entry.file_type().is_ok_and(|kind| kind.is_file())
            && entry.file_name().to_str().is_some_and(is_request_name);
        if !matches { continue; }
        let path = entry.path();
        let data = (|| {
            let mut raw = Vec::new();
            fs::File::open(&path).ok()?.take(MAX_REQUEST + 1).read_to_end(&mut raw).ok()?;
            if raw.len() as u64 > MAX_REQUEST { return None; }
            serde_json::from_slice::<Vec<PathBuf>>(&raw).ok()
        })();
        if fs::remove_file(path).is_ok() && let Some(data) = data {
            on_request(data.into_iter().filter(|path| acceptable(path)).take(16).collect());
        }
    }
}

pub(in crate::platform) fn configure(app: &AppHandle, directory: &Path) -> Result<bool, String> {
    fs::create_dir_all(directory).map_err(|error| error.to_string())?;
    let lock = fs::OpenOptions::new().create(true).truncate(false).read(true).write(true)
        .open(directory.join("instance.lock")).map_err(|error| error.to_string())?;
    let files = launch_files();
    match lock.try_lock() {
        Ok(()) => (),
        Err(fs::TryLockError::WouldBlock) => { forward(directory, &files)?; return Ok(false); }
        Err(error) => return Err(error.to_string()),
    }
    app.manage(PrimaryInstance { _lock: lock });
    app.state::<OpenInbox>().add(files);
    let handle = app.clone();
    let directory = directory.to_owned();
    std::thread::Builder::new().name("stringnote-windows-open".into()).spawn(move || {
        loop {
            std::thread::sleep(Duration::from_millis(750));
            drain(&directory, |files| {
                let handle = handle.clone();
                let _ = handle.clone().run_on_main_thread(move || {
                    handle.state::<OpenInbox>().add(files);
                    super::tray::reveal(&handle);
                    let _ = handle.emit("stringnote-platform-open", ());
                });
            });
        }
    }).map_err(|error| error.to_string())?;
    Ok(true)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn only_accepts_own_file_suffix_and_queue_names() {
        assert!(acceptable(Path::new(r"C:\音乐\原曲.XIANPU.ZIP")));
        assert!(acceptable(Path::new(r"C:\音乐\我的歌.xianpu.json")));
        assert!(acceptable(Path::new(r"C:\音乐\我的歌.xianpu")));
        assert!(acceptable(Path::new(r"C:\音乐\我的伴奏.xianpupack")));
        assert!(!acceptable(Path::new(r"C:\音乐\普通.zip")));
        assert!(!acceptable(Path::new(r"relative.xianpu.json")));
        assert!(is_request_name("1730000000000000-21.open"));
        assert!(!is_request_name("other.open"));
    }
}
