use flate2::{Compression, bufread::GzDecoder, write::GzEncoder};
use std::io::{Read, Write};
use tauri::ipc::{Request, Response};

const MAX_SHARE_BYTES: usize = super::MAX_IMPORT_BYTES;
const MAX_COMPACT_INPUT_BYTES: usize = 256 * 1024;
const SHARE_SIZE_ERROR: &str = "曲谱分享口令超过 64 MiB，建议改用曲谱文件。";
const INVALID_GZIP: &str = "分享口令的压缩数据不完整或已损坏。";

fn compress(input: &[u8], compact: bool) -> Result<Vec<u8>, String> {
    if compact && input.len() > MAX_COMPACT_INPUT_BYTES {
        return Err(SHARE_SIZE_ERROR.into());
    }
    let level = if compact { Compression::best() } else { Compression::default() };
    let mut encoder = GzEncoder::new(Vec::new(), level);
    encoder.write_all(input).map_err(|error| error.to_string())?;
    let bytes = encoder.finish().map_err(|error| error.to_string())?;
    if bytes.len() > MAX_SHARE_BYTES {
        return Err(SHARE_SIZE_ERROR.into());
    }
    Ok(bytes)
}

fn decompress(input: &[u8], max_output: usize) -> Result<Vec<u8>, String> {
    let mut decoder = GzDecoder::new(input);
    let mut bytes = Vec::new();
    decoder
        .by_ref()
        .take(max_output as u64 + 1)
        .read_to_end(&mut bytes)
        .map_err(|_| INVALID_GZIP.to_string())?;
    if bytes.len() > max_output {
        return Err(SHARE_SIZE_ERROR.into());
    }
    // CompressionStream/DecompressionStream use a single gzip member. The
    // bufread decoder validates its checksum and leaves any trailing bytes.
    if !decoder.into_inner().is_empty() {
        return Err(INVALID_GZIP.into());
    }
    Ok(bytes)
}

#[tauri::command(async)]
pub(super) fn compress_share_gzip(request: Request<'_>) -> Result<Response, String> {
    let bytes = super::upload(&request, MAX_SHARE_BYTES)?;
    let compact = request.headers().get("x-stringnote-compact")
        .and_then(|value| value.to_str().ok()) == Some("1");
    compress(&bytes, compact).map(Response::new)
}

#[tauri::command(async)]
pub(super) fn decompress_share_gzip(request: Request<'_>) -> Result<Response, String> {
    let bytes = super::upload(&request, MAX_SHARE_BYTES)?;
    decompress(&bytes, MAX_SHARE_BYTES).map(Response::new)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn share_gzip_roundtrip_enforces_output_bound() {
        let input = "弦笺 Gadd9 - μελωδία 🎸".repeat(256).into_bytes();
        let gzip = compress(&input, false).unwrap();
        assert!(gzip.starts_with(&[0x1f, 0x8b, 0x08]));
        assert_eq!(decompress(&gzip, input.len()).unwrap(), input);
        assert_eq!(
            decompress(&gzip, input.len() - 1).unwrap_err(),
            SHARE_SIZE_ERROR
        );
    }

    #[test]
    fn compact_share_gzip_is_lossless_and_gets_public_tab_sample_within_qr_capacity() {
        use base64::{Engine as _, engine::general_purpose::URL_SAFE_NO_PAD};
        let token = include_str!("../../../../docs/samples/wo-bu-nan-guo-li-ronghao-share.txt")
            .trim().strip_prefix("XIANPU://gz/").unwrap();
        let ordinary = URL_SAFE_NO_PAD.decode(token).unwrap();
        let score = decompress(&ordinary, MAX_COMPACT_INPUT_BYTES).unwrap();
        let compact = compress(&score, true).unwrap();
        let length = "XIANPU://gz/".len() + URL_SAFE_NO_PAD.encode(&compact).len();
        assert!(length <= 2953, "compact share token is {length} bytes");
        assert_eq!(decompress(&compact, MAX_COMPACT_INPUT_BYTES).unwrap(), score);
        assert!(compress(&vec![0; MAX_COMPACT_INPUT_BYTES + 1], true).is_err());
    }

    #[test]
    fn share_gzip_rejects_missing_footer_corrupt_checksum_and_trailing_bytes() {
        let mut gzip = compress(b"StringNote share fixture", false).unwrap();
        let size = gzip.len();
        assert!(decompress(&gzip[..size - 1], 128).is_err());
        gzip[size - 8] ^= 1;
        assert!(decompress(&gzip, 128).is_err());
        gzip[size - 8] ^= 1;
        gzip.push(0);
        assert!(decompress(&gzip, 128).is_err());
    }
}
