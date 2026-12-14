use std::{path::Path, process::Command};

pub(super) fn open_directory(path: &str) -> Result<(), String> {
    let directory = Path::new(path);
    if !directory.is_absolute() || !directory.is_dir() {
        return Err("找不到要在访达中打开的曲库目录。".into());
    }
    open(directory)
}

pub(super) fn open_external_url(url: &str) -> Result<(), String> {
    let repo = "https://github.com/li-songbai/StringNote";
    if url != repo && !url.strip_prefix(repo).is_some_and(|tail| tail.starts_with('/')) {
        return Err("只允许打开弦笺的 GitHub 页面。".into());
    }
    open(url)
}

fn open(value: impl AsRef<std::ffi::OsStr>) -> Result<(), String> {
    let output = Command::new("/usr/bin/open")
        .arg(value)
        .output()
        .map_err(|error| format!("无法打开：{error}"))?;
    if output.status.success() {
        Ok(())
    } else {
        Err(format!("系统未能打开：{}", String::from_utf8_lossy(&output.stderr).trim()))
    }
}
