use super::session::{Phase, Role, Session};
use super::types::*;
use super::{
    BUFFER_BYTES, CONFIRMED, EXPORTER, FRAME_DISCONNECT, FRAME_PING, FRAME_PONG, HANDSHAKE,
    HEADER_BYTES, MAX_FRAME_PAYLOAD, MAX_ITEM_ID_BYTES, MAX_TITLE_BYTES, POLL_INTERVAL,
};
use crate::lan_share::{TimedStream, score_title, sha256};
use ring::{
    digest,
    rand::{SecureRandom, SystemRandom},
};
use rustls::{ClientConnection, ServerConnection, StreamOwned};
use serde::{Deserialize, Serialize};
use std::{
    io::{self, Read, Write},
    sync::atomic::{AtomicU64, Ordering},
    time::{Duration, Instant},
};
use subtle::ConstantTimeEq;

pub(super) fn random_nonce() -> Result<[u8; 32], String> {
    let mut nonce = [0; 32];
    SystemRandom::new()
        .fill(&mut nonce)
        .map_err(|_| "无法生成安全的配对挑战。")?;
    Ok(nonce)
}

pub(super) fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|byte| format!("{byte:02x}")).collect()
}

pub(super) fn parse_pin(value: &str) -> Result<[u8; 32], String> {
    let invalid = || "附近设备的临时身份指纹无效。".to_owned();
    if value.len() != 64
        || !value
            .bytes()
            .all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte))
    {
        return Err(invalid());
    }
    let mut pin = [0; 32];
    for (index, byte) in pin.iter_mut().enumerate() {
        *byte = u8::from_str_radix(&value[index * 2..index * 2 + 2], 16).map_err(|_| invalid())?;
    }
    Ok(pin)
}

pub(super) fn ensure_length(kind: PayloadKind, bytes: u64) -> Result<(), String> {
    if !(1..=kind.max_bytes()).contains(&bytes) {
        return Err(match kind {
            PayloadKind::Score => "单首曲谱必须在 2 MiB 以内。",
            PayloadKind::PracticePack => "含伴奏练琴包必须在 64 MiB 以内。",
        }
        .into());
    }
    Ok(())
}

pub(super) fn validate_item_id(id: &str) -> Result<(), String> {
    if id.is_empty()
        || id.len() > MAX_ITEM_ID_BYTES
        || !id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_'))
    {
        return Err("附近传输条目标识无效。".into());
    }
    Ok(())
}

pub(super) enum EncryptedStream {
    In(StreamOwned<ServerConnection, TimedStream>),
    Out(StreamOwned<ClientConnection, TimedStream>),
}

impl EncryptedStream {
    pub(super) fn alpn(&self) -> Option<&[u8]> {
        match self {
            Self::In(stream) => stream.conn.alpn_protocol(),
            Self::Out(stream) => stream.conn.alpn_protocol(),
        }
    }

    fn exporter(&self, context: &[u8; 64]) -> Result<[u8; 8], String> {
        let buffer = [0; 8];
        let result = match self {
            Self::In(stream) => stream
                .conn
                .export_keying_material(buffer, EXPORTER, Some(context)),
            Self::Out(stream) => {
                stream
                    .conn
                    .export_keying_material(buffer, EXPORTER, Some(context))
            }
        };
        result.map_err(|_| "加密通道未能生成配对码。".into())
    }

    pub(super) fn control(&mut self, byte: u8) -> io::Result<()> {
        self.write_all(&[byte])?;
        self.flush()
    }

    pub(super) fn read_control(&mut self) -> io::Result<u8> {
        let mut byte = [0];
        self.read_exact(&mut byte)?;
        Ok(byte[0])
    }

    pub(super) fn set_deadline(&mut self, deadline: Instant) {
        match self {
            Self::In(stream) => stream.sock.deadline = deadline,
            Self::Out(stream) => stream.sock.deadline = deadline,
        }
    }
}

impl Read for EncryptedStream {
    fn read(&mut self, buffer: &mut [u8]) -> io::Result<usize> {
        match self {
            Self::In(stream) => stream.read(buffer),
            Self::Out(stream) => stream.read(buffer),
        }
    }
}
impl Write for EncryptedStream {
    fn write(&mut self, buffer: &[u8]) -> io::Result<usize> {
        match self {
            Self::In(stream) => stream.write(buffer),
            Self::Out(stream) => stream.write(buffer),
        }
    }
    fn flush(&mut self) -> io::Result<()> {
        match self {
            Self::In(stream) => stream.flush(),
            Self::Out(stream) => stream.flush(),
        }
    }
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct WireBatchDecision {
    pub(super) batch_id: String,
    pub(super) accepted_ids: Vec<String>,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct WireItemStart {
    pub(super) item_id: String,
    pub(super) bytes: u64,
    pub(super) sha256: String,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct WireItemAbort {
    pub(super) item_id: String,
    pub(super) reason: Option<String>,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct WireItemResult {
    pub(super) item_id: String,
    pub(super) committed: bool,
    pub(super) imported_id: Option<String>,
    pub(super) detail: Option<String>,
}

pub(super) enum PollFrame {
    Timeout,
    Eof,
    Frame(u8, Vec<u8>),
}

pub(super) fn write_frame(stream: &mut EncryptedStream, kind: u8, payload: &[u8]) -> io::Result<()> {
    if payload.len() > MAX_FRAME_PAYLOAD {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "nearby frame too large",
        ));
    }
    let mut header = [0u8; 5];
    header[0] = kind;
    header[1..5].copy_from_slice(&(payload.len() as u32).to_be_bytes());
    stream.write_all(&header)?;
    if !payload.is_empty() {
        stream.write_all(payload)?;
    }
    stream.flush()
}

pub(super) fn write_json_frame<T: Serialize>(
    stream: &mut EncryptedStream,
    kind: u8,
    value: &T,
) -> Result<(), String> {
    let payload = serde_json::to_vec(value).map_err(|_| "无法编码附近传输控制消息。")?;
    write_frame(stream, kind, &payload).map_err(|_| "附近连接已断开。".into())
}

pub(super) fn try_read_frame(
    stream: &mut EncryptedStream,
    poll_timeout: Duration,
    body_deadline: Instant,
) -> Result<PollFrame, String> {
    let mut first = [0u8; 1];
    stream.set_deadline(Instant::now() + poll_timeout);
    match stream.read(&mut first) {
        Ok(0) => return Ok(PollFrame::Eof),
        Ok(_) => {}
        Err(error)
            if matches!(
                error.kind(),
                io::ErrorKind::WouldBlock | io::ErrorKind::TimedOut
            ) =>
        {
            return Ok(PollFrame::Timeout);
        }
        Err(_) => return Err("附近连接已中断。".into()),
    }
    stream.set_deadline(body_deadline);
    let mut len_buf = [0u8; 4];
    stream
        .read_exact(&mut len_buf)
        .map_err(|_| "附近连接在读取消息头时中断。")?;
    let len = u32::from_be_bytes(len_buf) as usize;
    if len > MAX_FRAME_PAYLOAD {
        return Err("收到超出长度限制的附近传输消息。".into());
    }
    let mut payload = vec![0u8; len];
    if len > 0 {
        stream
            .read_exact(&mut payload)
            .map_err(|_| "附近连接在读取消息体时中断。")?;
    }
    Ok(PollFrame::Frame(first[0], payload))
}

pub(super) fn read_frame_with_keepalive(
    stream: &mut EncryptedStream,
    session: &Session,
    deadline: Instant,
) -> Result<Option<(u8, Vec<u8>)>, String> {
    loop {
        if let Ok(mut progress) = session.lock() {
            session.expire(&mut progress);
            if progress.disconnect_requested || !progress.phase.active() {
                return Ok(None);
            }
        }
        if Instant::now() >= deadline {
            return Err("等待对方响应超时，连接已断开。".into());
        }
        match try_read_frame(stream, POLL_INTERVAL, deadline)? {
            PollFrame::Timeout => continue,
            PollFrame::Eof => return Ok(None),
            PollFrame::Frame(FRAME_PING, _) => {
                stream.set_deadline(Instant::now() + HANDSHAKE);
                let _ = write_frame(stream, FRAME_PONG, &[]);
                continue;
            }
            PollFrame::Frame(FRAME_PONG, _) => continue,
            PollFrame::Frame(FRAME_DISCONNECT, _) => return Ok(None),
            PollFrame::Frame(kind, payload) => return Ok(Some((kind, payload))),
        }
    }
}

pub(super) fn pairing_code(stream: &mut EncryptedStream, role: Role) -> Result<String, String> {
    let nonce = random_nonce()?;
    let commitment = sha256(&nonce);
    let mut peer_commitment = [0; 32];
    // Commit before revealing on either independently negotiated channel. A
    // relaying peer therefore cannot adapt a challenge after observing it.
    stream
        .write_all(&commitment)
        .and_then(|_| stream.flush())
        .and_then(|_| stream.read_exact(&mut peer_commitment))
        .map_err(|_| "配对连接提前断开。")?;
    if commitment == peer_commitment {
        return Err("收到无效的配对挑战。".into());
    }
    let mut peer_nonce = [0; 32];
    stream
        .write_all(&nonce)
        .and_then(|_| stream.flush())
        .and_then(|_| stream.read_exact(&mut peer_nonce))
        .map_err(|_| "配对连接提前断开。")?;
    if !bool::from(sha256(&peer_nonce).ct_eq(&peer_commitment)) {
        return Err("对方的加密配对挑战不一致，已断开。".into());
    }
    let (sender, receiver) = if role == Role::Sender {
        (nonce, peer_nonce)
    } else {
        (peer_nonce, nonce)
    };
    let mut context = [0u8; 64];
    context[..32].copy_from_slice(&sender);
    context[32..].copy_from_slice(&receiver);
    Ok(format!(
        "{:08}",
        u64::from_be_bytes(stream.exporter(&context)?) % 100_000_000
    ))
}

pub(super) fn wait_for_pair(stream: &mut EncryptedStream, session: &Session) -> Result<(), String> {
    let mut progress = session.lock()?;
    while matches!(progress.phase, Phase::Pairing(_)) {
        progress = session.wait(progress)?;
    }
    if !matches!(progress.phase, Phase::WaitingForPeer(_)) {
        return Err(progress.phase.error());
    }
    drop(progress);
    stream
        .control(CONFIRMED)
        .map_err(|_| "对方已取消配对或离开附近。")?;
    if stream.read_control().ok() != Some(CONFIRMED) {
        return Err("对方未确认配对，未传送曲谱。".into());
    }
    Ok(())
}

pub(super) fn pair(stream: &mut EncryptedStream, session: &Session) -> Result<(), String> {
    let code = pairing_code(stream, session.role)?;
    session.publish(Phase::Pairing(code))?;
    wait_for_pair(stream, session)
}

pub(super) fn copy_and_hash(
    input: &mut impl Read,
    output: &mut impl Write,
    remaining: u64,
    progress: Option<&AtomicU64>,
) -> io::Result<[u8; 32]> {
    let mut hash = digest::Context::new(&digest::SHA256);
    let mut buffer = [0; BUFFER_BYTES];
    let mut left = remaining;
    while left > 0 {
        let size = left.min(BUFFER_BYTES as u64) as usize;
        input.read_exact(&mut buffer[..size])?;
        output.write_all(&buffer[..size])?;
        hash.update(&buffer[..size]);
        left -= size as u64;
        if let Some(progress) = progress {
            progress.store(remaining - left, Ordering::Relaxed);
        }
    }
    let mut answer = [0; 32];
    answer.copy_from_slice(hash.finish().as_ref());
    Ok(answer)
}

pub(super) fn write_offer(
    stream: &mut impl Write,
    kind: PayloadKind,
    title: &str,
    bytes: u64,
    hash: [u8; 32],
) -> io::Result<()> {
    let mut header = [0; HEADER_BYTES];
    header[0] = kind.tag();
    header[1..3].copy_from_slice(&(title.len() as u16).to_be_bytes());
    header[3..11].copy_from_slice(&bytes.to_be_bytes());
    header[11..].copy_from_slice(&hash);
    stream.write_all(&header)?;
    stream.write_all(title.as_bytes())?;
    stream.flush()
}

pub(super) fn read_offer(stream: &mut impl Read, id: &str) -> Result<(NearbyOffer, [u8; 32]), String> {
    let mut header = [0; HEADER_BYTES];
    stream
        .read_exact(&mut header)
        .map_err(|_| "没有读取到待接收的曲谱信息。")?;
    let kind = PayloadKind::from_tag(header[0])?;
    let title_size = u16::from_be_bytes([header[1], header[2]]) as usize;
    let bytes = u64::from_be_bytes(
        header[3..11]
            .try_into()
            .map_err(|_| "附近分享的大小无效。")?,
    );
    ensure_length(kind, bytes)?;
    if !(1..=MAX_TITLE_BYTES).contains(&title_size) {
        return Err("附近分享的曲名无效。".into());
    }
    let mut title = vec![0; title_size];
    stream
        .read_exact(&mut title)
        .map_err(|_| "无法读取曲名。")?;
    let title = String::from_utf8(title).map_err(|_| "曲名格式无效。")?;
    if title != score_title(&title) {
        return Err("附近分享的曲名无效。".into());
    }
    let hash = header[11..]
        .try_into()
        .map_err(|_| "附近分享的校验值无效。")?;
    Ok((
        NearbyOffer {
            id: id.into(),
            kind,
            title,
            bytes,
        },
        hash,
    ))
}
