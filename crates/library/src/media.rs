//! Content-addressed media asset storage, SHA-256 verification, and rollback cleanup.
//!
//! `CreatedAssets` tracks newly written files inside an in-progress SQLite transaction
//! and deletes them on drop if the transaction fails or rolls back, without ever touching
//! pre-existing shared assets.

use crate::{MAX_DECK_AUDIO_BYTES, Result};
use rusqlite::{Connection, Transaction, params};
use sha2::{Digest, Sha256};
use std::{
    fs,
    io::{Read, Write},
    path::{Path, PathBuf},
};
use tempfile::NamedTempFile;

pub(crate) fn hex_digest(bytes: &[u8]) -> String {
    Sha256::digest(bytes)
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect()
}

pub(crate) fn table_exists(conn: &Connection, table: &str) -> Result<bool> {
    Ok(conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = ?1)",
        [table],
        |row| row.get(0),
    )?)
}

pub(crate) fn verify_file_sha256(
    path: &Path,
    expected_size: u64,
    expected_hash: &str,
) -> Result<bool> {
    let mut reader = fs::File::open(path)?.take(expected_size.saturating_add(1));
    let mut hasher = Sha256::new();
    let mut total = 0_u64;
    let mut buffer = [0_u8; 64 * 1024];
    loop {
        let count = reader.read(&mut buffer)?;
        if count == 0 {
            break;
        }
        total += count as u64;
        if total > expected_size {
            return Ok(false);
        }
        hasher.update(&buffer[..count]);
    }
    if total != expected_size {
        return Ok(false);
    }
    let digest: String = hasher
        .finalize()
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect();
    Ok(digest == expected_hash)
}

#[derive(Default)]
pub(crate) struct CreatedAssets(Vec<PathBuf>);

impl CreatedAssets {
    fn record(&mut self, path: PathBuf) {
        self.0.push(path);
    }

    pub(crate) fn commit(&mut self) {
        self.0.clear();
    }
}

impl Drop for CreatedAssets {
    fn drop(&mut self) {
        for path in self.0.drain(..) {
            let _ = fs::remove_file(path);
        }
    }
}

pub(crate) fn store_audio(
    tx: &Transaction<'_>,
    assets: &Path,
    bytes: &[u8],
    created: &mut CreatedAssets,
) -> Result<String> {
    if bytes.len() > MAX_DECK_AUDIO_BYTES {
        return Err("伴奏文件不能超过 64 MiB。".into());
    }
    let standard_container = bytes.starts_with(b"fLaC")
        || bytes.starts_with(b"OggS")
        || bytes.starts_with(b"ID3")
        || bytes.get(4..8) == Some(b"ftyp")
        || (bytes.starts_with(b"RIFF") && bytes.get(8..12) == Some(b"WAVE"))
        || bytes.starts_with(&[0x30, 0x26, 0xB2, 0x75, 0x8E, 0x66, 0xCF, 0x11]);
    let mpeg_sync = matches!(bytes, [0xff, marker, ..] if marker & 0xe0 == 0xe0);
    if bytes.len() < 12 || !(standard_container || mpeg_sync) {
        return Err("伴奏文件头与受支持的音频格式不符。".into());
    }
    store_asset_bytes(tx, assets, bytes, created)
}

pub(crate) fn store_asset_bytes(
    tx: &Transaction<'_>,
    assets: &Path,
    bytes: &[u8],
    created: &mut CreatedAssets,
) -> Result<String> {
    let hash = hex_digest(bytes);
    let path = assets.join(&hash);
    match fs::symlink_metadata(&path) {
        Ok(metadata) => {
            // A hash in the filename is not proof that a previously saved resource is still valid.
            // Compare against the new bytes with a small buffer; do not rewrite an existing asset.
            let damaged = || {
                format!(
                    "本地已有同名摘要的音频资源，但内容已损坏（{hash}）。请用完整曲库备份恢复。"
                )
            };
            if !metadata.is_file() || metadata.len() != bytes.len() as u64 {
                return Err(damaged().into());
            }
            let mut file = fs::File::open(&path)?;
            let mut buffer = [0u8; 64 * 1024];
            for chunk in bytes.chunks(buffer.len()) {
                let buffer = &mut buffer[..chunk.len()];
                if file.read_exact(buffer).is_err() || buffer != chunk {
                    return Err(damaged().into());
                }
            }
            if file.read(&mut buffer[..1])? != 0 {
                return Err(damaged().into());
            }
        }
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
            let mut staged = NamedTempFile::new_in(assets)?;
            staged.write_all(bytes)?;
            staged.as_file().sync_all()?;
            staged.persist_noclobber(&path)?;
            created.record(path);
        }
        Err(error) => return Err(error.into()),
    }
    tx.execute(
        "INSERT INTO media_assets VALUES (?1, ?2) ON CONFLICT(sha256) DO NOTHING",
        params![hash, bytes.len() as i64],
    )?;
    Ok(hash)
}
