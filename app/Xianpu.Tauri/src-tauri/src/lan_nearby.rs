//! Foreground nearby transfers. Discovery is an untrusted route and certificate hint;
//! manual verification authenticates a fresh TLS channel, not a device name.
//!
//! Protocol negotiation via TLS 1.3 ALPN:
//! - `stringnote-nearby/2`: persistent paired session supporting multi-song click-to-send
//!   and batch offers over a framed channel until explicit disconnect or 5-minute idle expiry.
//! - `stringnote-nearby/1`: legacy single-file transfer for compatibility with v2.0.5 peers.
use crate::lan_share::{
    LocalSubnet, TimedStream, allowed_ip, device_id, pinned_client, pinned_client_with_alpns,
    score_title, server_config_with_alpns, sha256, unix_millis,
};
use ring::{
    digest,
    rand::{SecureRandom, SystemRandom},
};
use rustls::{ClientConnection, ServerConfig, ServerConnection, StreamOwned};
use serde::{Deserialize, Serialize};
use std::{
    collections::{HashMap, HashSet, VecDeque},
    fs::File,
    io::{self, Read, Seek, Write},
    net::{IpAddr, Ipv4Addr, Shutdown, SocketAddr, SocketAddrV4, TcpListener, TcpStream},
    path::{Path, PathBuf},
    sync::{
        Arc, Condvar, Mutex, MutexGuard,
        atomic::{AtomicU64, Ordering},
    },
    thread,
    time::{Duration, Instant},
};
use subtle::ConstantTimeEq;
use tempfile::NamedTempFile;

const ALPN_V1: &[u8] = b"stringnote-nearby/1";
const ALPN_V2: &[u8] = b"stringnote-nearby/2";
const EXPORTER: &[u8] = b"EXPORTER-StringNote-Nearby-SAS-v1";
const LIFETIME: Duration = Duration::from_secs(180);
const IDLE_SESSION_LIFETIME: Duration = Duration::from_secs(300);
const TRANSFER_IO_TIMEOUT: Duration = Duration::from_secs(120);
const HANDSHAKE: Duration = Duration::from_secs(4);
const HEARTBEAT_INTERVAL: Duration = Duration::from_secs(15);
const HEARTBEAT_TIMEOUT: Duration = Duration::from_secs(45);
const POLL_INTERVAL: Duration = Duration::from_millis(100);
const BUFFER_BYTES: usize = 64 * 1024;
const MAX_FRAME_PAYLOAD: usize = 128 * 1024;
const MAX_TITLE_BYTES: usize = 512;
const MAX_ITEM_ID_BYTES: usize = 64;
const MAX_BATCH_ITEMS: usize = 50;
const MAX_SESSION_ITEMS: usize = 200;
const OFFER_SIZE_SLACK_BYTES: u64 = 512 * 1024;
const HEADER_BYTES: usize = 43;
const CONFIRMED: u8 = b'Y';
const READY: u8 = b'R';
const COMMITTED: u8 = b'K';
const DECLINED: u8 = b'N';
const END: &[u8; 4] = b"SNE!";

const FRAME_BATCH_OFFER: u8 = 0x01;
const FRAME_BATCH_DECISION: u8 = 0x02;
const FRAME_ITEM_START: u8 = 0x03;
const FRAME_DATA_CHUNK: u8 = 0x04;
const FRAME_ITEM_END: u8 = 0x05;
const FRAME_ITEM_ABORT: u8 = 0x06;
const FRAME_ITEM_RESULT: u8 = 0x08;
const FRAME_PING: u8 = 0x09;
const FRAME_PONG: u8 = 0x0A;
const FRAME_DISCONNECT: u8 = 0xFF;

#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum PayloadKind {
    Score,
    PracticePack,
}

impl PayloadKind {
    pub fn max_bytes(self) -> u64 {
        match self {
            Self::Score => 2 * 1024 * 1024,
            Self::PracticePack => 64 * 1024 * 1024,
        }
    }

    fn tag(self) -> u8 {
        match self {
            Self::Score => 1,
            Self::PracticePack => 2,
        }
    }

    fn from_tag(tag: u8) -> Result<Self, String> {
        match tag {
            1 => Ok(Self::Score),
            2 => Ok(Self::PracticePack),
            _ => Err("不支持这项附近分享的文件类型。".into()),
        }
    }
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NearbyEndpoint {
    pub device_id: String,
    pub fingerprint: String,
    pub port: u16,
    pub expires_at: u64,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Pairing {
    pub id: String,
    pub code: String,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NearbyOffer {
    pub id: String,
    pub kind: PayloadKind,
    pub title: String,
    pub bytes: u64,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BatchOfferItem {
    pub item_id: String,
    pub kind: PayloadKind,
    pub title: String,
    pub bytes: u64,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BatchOffer {
    pub batch_id: String,
    pub items: Vec<BatchOfferItem>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TransferItemRecord {
    pub item_id: String,
    pub song_id: Option<String>,
    pub kind: PayloadKind,
    pub title: String,
    pub bytes: u64,
    pub transferred: u64,
    pub status: &'static str,
    pub imported_id: Option<String>,
    pub detail: Option<String>,
}

pub struct QueuedSendItem {
    pub item_id: String,
    pub song_id: Option<String>,
    pub kind: PayloadKind,
    pub title: String,
    pub bytes: u64,
    pub prepare: Box<dyn FnOnce() -> Result<NamedTempFile, String> + Send>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BatchItemOutcome {
    pub item_id: String,
    pub imported_id: Option<String>,
    pub detail: Option<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NearbyStatus {
    pub id: Option<String>,
    pub phase: &'static str,
    pub role: Option<&'static str>,
    pub protocol_v2: bool,
    pub pairing: Option<Pairing>,
    pub offer: Option<NearbyOffer>,
    pub batch_offer: Option<BatchOffer>,
    pub items: Vec<TransferItemRecord>,
    pub active_item_id: Option<String>,
    pub imported_id: Option<String>,
    pub detail: Option<String>,
    pub bytes_transferred: u64,
    pub total_bytes: u64,
}

#[derive(Default)]
pub struct NearbyTransfer(Mutex<Option<Arc<Session>>>);

#[derive(Clone, Copy, Eq, PartialEq)]
enum Role {
    Sender,
    Receiver,
}

enum Phase {
    Listening,
    // Hidden until the accepted socket finishes TLS and the pairing challenge.
    // A failed probe returns to this original idle deadline, not a new one.
    Probing(Instant),
    Connecting,
    Pairing(String),
    WaitingForPeer(String),
    PairedIdle,
    AwaitingApproval(NearbyOffer),
    AwaitingBatchApproval(BatchOffer),
    AwaitingRemoteApproval,
    AwaitingRemoteBatchApproval,
    Sending,
    BatchSending,
    Receiving(NearbyOffer),
    BatchReceiving(String),
    Verified(NearbyOffer, NamedTempFile),
    Committing,
    Sent,
    Received(String),
    Disconnected,
    Cancelled,
    Expired,
    Failed(String),
}

impl Phase {
    fn name(&self) -> &'static str {
        match self {
            Self::Listening | Self::Probing(_) => "listening",
            Self::Connecting => "connecting",
            Self::Pairing(_) => "pairing",
            Self::WaitingForPeer(_) => "waitingForPeer",
            Self::PairedIdle => "pairedIdle",
            Self::AwaitingApproval(_) => "awaitingApproval",
            Self::AwaitingBatchApproval(_) => "awaitingBatchApproval",
            Self::AwaitingRemoteApproval => "awaitingRemoteApproval",
            Self::AwaitingRemoteBatchApproval => "awaitingRemoteBatchApproval",
            Self::Sending => "sending",
            Self::BatchSending => "batchSending",
            Self::Receiving(_) | Self::Verified(..) => "receiving",
            Self::BatchReceiving(_) => "batchReceiving",
            Self::Committing => "committing",
            Self::Sent => "sent",
            Self::Received(_) => "received",
            Self::Disconnected => "disconnected",
            Self::Cancelled => "cancelled",
            Self::Expired => "expired",
            Self::Failed(_) => "failed",
        }
    }

    fn active(&self) -> bool {
        !matches!(
            self,
            Self::Sent
                | Self::Received(_)
                | Self::Disconnected
                | Self::Cancelled
                | Self::Expired
                | Self::Failed(_)
        )
    }

    fn error(&self) -> String {
        match self {
            Self::Disconnected => "附近连接已断开。".into(),
            Self::Cancelled => "附近互传已取消。".into(),
            Self::Expired => "附近互传已超时，请重新配对。".into(),
            Self::Failed(error) => error.clone(),
            _ => "没有等待此操作的附近互传会话。".into(),
        }
    }
}

struct PendingBatch {
    batch_id: String,
    items: Vec<QueuedSendItem>,
}

struct PendingCommit {
    item_id: String,
    offer: NearbyOffer,
    file: NamedTempFile,
}

struct Progress {
    phase: Phase,
    socket: Option<TcpStream>,
    deadline: Instant,
    protocol_v2: bool,
    disconnect_requested: bool,
    abort_item_ids: HashSet<String>,
    pending_batches: VecDeque<PendingBatch>,
    batch_decision: Option<(String, Vec<String>)>,
    pending_commit: Option<PendingCommit>,
    commit_result: Option<(String, Result<String, String>)>,
    committing_item: bool,
    items: Vec<TransferItemRecord>,
    active_item_id: Option<String>,
}

struct Session {
    id: String,
    role: Role,
    progress: Mutex<Progress>,
    changed: Condvar,
    bytes: AtomicU64,
    total: AtomicU64,
}

impl Session {
    fn new(id: String, role: Role, phase: Phase, total: u64) -> Arc<Self> {
        Arc::new(Self {
            id,
            role,
            progress: Mutex::new(Progress {
                phase,
                socket: None,
                deadline: Instant::now() + LIFETIME,
                protocol_v2: false,
                disconnect_requested: false,
                abort_item_ids: HashSet::new(),
                pending_batches: VecDeque::new(),
                batch_decision: None,
                pending_commit: None,
                commit_result: None,
                committing_item: false,
                items: Vec::new(),
                active_item_id: None,
            }),
            changed: Condvar::new(),
            bytes: AtomicU64::new(0),
            total: AtomicU64::new(total),
        })
    }

    fn lock(&self) -> Result<MutexGuard<'_, Progress>, String> {
        self.progress
            .lock()
            .map_err(|_| "附近互传会话不可用。".into())
    }

    fn set(&self, progress: &mut Progress, phase: Phase) {
        progress.phase = phase;
        self.changed.notify_all();
    }

    fn stop(&self, progress: &mut Progress, phase: Phase) {
        progress.pending_commit = None;
        progress.pending_batches.clear();
        progress.batch_decision = None;
        self.set(progress, phase);
        if let Some(socket) = progress.socket.take() {
            let _ = socket.shutdown(Shutdown::Both);
        }
    }

    fn expire(&self, progress: &mut Progress) {
        if Instant::now() >= progress.deadline
            && progress.phase.active()
            && !matches!(progress.phase, Phase::Committing)
            && !progress.committing_item
        {
            if matches!(progress.phase, Phase::Probing(_)) {
                self.restore_idle(progress);
            } else {
                self.stop(progress, Phase::Expired);
            }
        }
    }

    fn restore_idle(&self, progress: &mut Progress) {
        if let Phase::Probing(idle_deadline) = progress.phase {
            progress.deadline = idle_deadline;
            let phase = if Instant::now() < idle_deadline {
                Phase::Listening
            } else {
                Phase::Expired
            };
            self.stop(progress, phase);
        }
    }

    fn live(&self, progress: &mut Progress) -> Result<(), String> {
        self.expire(progress);
        if progress.phase.active() {
            Ok(())
        } else {
            Err(progress.phase.error())
        }
    }

    fn publish(&self, phase: Phase) -> Result<(), String> {
        let mut progress = self.lock()?;
        self.live(&mut progress)?;
        self.set(&mut progress, phase);
        Ok(())
    }

    fn refresh_idle_deadline(&self, progress: &mut Progress) {
        let window = if progress.protocol_v2 {
            IDLE_SESSION_LIFETIME
        } else {
            LIFETIME
        };
        progress.deadline = Instant::now() + window;
    }

    fn record_items(&self, progress: &mut Progress, entries: Vec<TransferItemRecord>) {
        progress.items.extend(entries);
        if progress.items.len() > MAX_SESSION_ITEMS {
            let excess = progress.items.len() - MAX_SESSION_ITEMS;
            progress.items.drain(..excess);
        }
        self.changed.notify_all();
    }

    fn update_item(
        &self,
        item_id: &str,
        status: &'static str,
        transferred: Option<u64>,
        bytes: Option<u64>,
        imported_id: Option<String>,
        detail: Option<String>,
    ) {
        if let Ok(mut progress) = self.lock() {
            if let Some(record) = progress.items.iter_mut().find(|r| r.item_id == item_id) {
                record.status = status;
                if let Some(value) = transferred {
                    record.transferred = value;
                }
                if let Some(value) = bytes {
                    record.bytes = value;
                }
                if imported_id.is_some() {
                    record.imported_id = imported_id;
                }
                if detail.is_some() {
                    record.detail = detail;
                }
            }
            self.changed.notify_all();
        }
    }

    fn set_socket(&self, socket: &TcpStream) -> Result<Instant, String> {
        let mut progress = self.lock()?;
        self.live(&mut progress)?;
        progress.socket = Some(socket.try_clone().map_err(|_| "无法管理附近连接。")?);
        Ok(progress.deadline)
    }

    fn begin_probe(&self, socket: &TcpStream) -> Result<Instant, String> {
        let mut progress = self.lock()?;
        self.live(&mut progress)?;
        if !matches!(progress.phase, Phase::Listening) {
            return Err(progress.phase.error());
        }
        progress.socket = Some(socket.try_clone().map_err(|_| "无法管理附近连接。")?);
        let idle_deadline = progress.deadline;
        progress.deadline = Instant::now() + HANDSHAKE;
        self.set(&mut progress, Phase::Probing(idle_deadline));
        Ok(progress.deadline)
    }

    fn finish_probe(&self, code: String) -> Result<Instant, String> {
        let mut progress = self.lock()?;
        self.live(&mut progress)?;
        if !matches!(progress.phase, Phase::Probing(_)) {
            return Err(progress.phase.error());
        }
        progress.deadline = Instant::now() + LIFETIME;
        self.set(&mut progress, Phase::Pairing(code));
        Ok(progress.deadline)
    }

    fn wait<'a>(&self, lock: MutexGuard<'a, Progress>) -> Result<MutexGuard<'a, Progress>, String> {
        let remaining = lock.deadline.saturating_duration_since(Instant::now());
        let (mut lock, _) = self
            .changed
            .wait_timeout(lock, remaining)
            .map_err(|_| "附近互传会话不可用。")?;
        self.expire(&mut lock);
        Ok(lock)
    }

    fn wait_for<'a>(
        &self,
        lock: MutexGuard<'a, Progress>,
        limit: Duration,
    ) -> Result<MutexGuard<'a, Progress>, String> {
        let remaining = lock
            .deadline
            .saturating_duration_since(Instant::now())
            .min(limit);
        let (mut lock, _) = self
            .changed
            .wait_timeout(lock, remaining)
            .map_err(|_| "附近互传会话不可用。")?;
        self.expire(&mut lock);
        Ok(lock)
    }
}

impl NearbyTransfer {
    fn session(&self) -> Result<Option<Arc<Session>>, String> {
        Ok(self.0.lock().map_err(|_| "附近互传会话不可用。")?.clone())
    }

    fn spawn(
        &self,
        session: Arc<Session>,
        worker: impl FnOnce(&Session) -> Result<(), String> + Send + 'static,
    ) -> Result<(), String> {
        let mut slot = self.0.lock().map_err(|_| "附近互传会话不可用。")?;
        if let Some(current) = slot.as_ref() {
            let mut progress = current.lock()?;
            current.expire(&mut progress);
            if progress.phase.active() {
                return Err("已有附近互传进行中。".into());
            }
        }
        let work = Arc::clone(&session);
        thread::Builder::new()
            .name("stringnote-nearby".into())
            .spawn(move || {
                let result = worker(&work);
                if let Ok(mut progress) = work.lock() {
                    progress.socket = None;
                    progress.active_item_id = None;
                    if let Err(error) = result
                        && progress.phase.active()
                        && !matches!(progress.phase, Phase::Committing)
                        && !progress.committing_item
                    {
                        work.set(&mut progress, Phase::Failed(error));
                    } else {
                        work.changed.notify_all();
                    }
                }
            })
            .map_err(|_| "无法启动附近互传。")?;
        *slot = Some(session);
        Ok(())
    }

    pub fn start_receive(
        &self,
        bind_ip: Ipv4Addr,
        netmask: Ipv4Addr,
        scratch_dir: PathBuf,
    ) -> Result<NearbyEndpoint, String> {
        let subnet = LocalSubnet::new(bind_ip, netmask)?;
        if !scratch_dir.is_dir() {
            return Err("附近接收的应用缓存目录不可用。".into());
        }
        let listener = TcpListener::bind(SocketAddrV4::new(bind_ip, 0))
            .map_err(|_| "无法在选定网卡开启附近接收，请检查系统权限。")?;
        listener
            .set_nonblocking(true)
            .map_err(|_| "无法开启附近接收。")?;
        let port = listener
            .local_addr()
            .map_err(|_| "无法取得附近接收端口。")?
            .port();
        let (config, fingerprint) = server_config_with_alpns(&[ALPN_V2, ALPN_V1])?;
        let id = device_id(&fingerprint);
        let session = Session::new(id.clone(), Role::Receiver, Phase::Listening, 0);
        let expires_at = unix_millis()? + LIFETIME.as_millis() as u64;
        self.spawn(session, move |session| {
            receive(listener, config, subnet, &scratch_dir, session)
        })?;
        Ok(NearbyEndpoint {
            device_id: id,
            fingerprint: hex(&fingerprint),
            port,
            expires_at,
        })
    }

    pub fn start_send(
        &self,
        endpoint: SocketAddrV4,
        fingerprint: &str,
        kind: PayloadKind,
        title: &str,
        file: NamedTempFile,
    ) -> Result<(), String> {
        if !allowed_ip(*endpoint.ip()) || endpoint.port() < 1024 {
            return Err("请选择本地 IPv4 网络中的附近设备。".into());
        }
        let pin = parse_pin(fingerprint)?;
        let bytes = file
            .as_file()
            .metadata()
            .map_err(|_| "无法读取待发送曲谱。")?
            .len();
        ensure_length(kind, bytes)?;
        let title = score_title(title);
        let session = Session::new(
            hex(&random_nonce()?[..8]),
            Role::Sender,
            Phase::Connecting,
            bytes,
        );
        self.spawn(session, move |session| {
            send_v1_direct(endpoint, pin, kind, title, file, session)
        })
    }

    /// Connect and pair with a nearby peer, keeping the TLS 1.3 channel open for
    /// repeated click-to-send or multi-song batch transfers (`stringnote-nearby/2`).
    /// Falls back cleanly to single-item send when connecting to a v2.0.5 (`v1`) peer.
    pub fn start_pair(&self, endpoint: SocketAddrV4, fingerprint: &str) -> Result<String, String> {
        if !allowed_ip(*endpoint.ip()) || endpoint.port() < 1024 {
            return Err("请选择本地 IPv4 网络中的附近设备。".into());
        }
        let pin = parse_pin(fingerprint)?;
        let id = hex(&random_nonce()?[..8]);
        let session = Session::new(id.clone(), Role::Sender, Phase::Connecting, 0);
        self.spawn(session, move |session| send_paired(endpoint, pin, session))?;
        Ok(id)
    }

    /// Queue one or more songs to send over an active paired sender session.
    pub fn queue_batch(
        &self,
        session_id: &str,
        items: Vec<QueuedSendItem>,
    ) -> Result<String, String> {
        if items.is_empty() || items.len() > MAX_BATCH_ITEMS {
            return Err(format!("每次最多选择 1 至 {MAX_BATCH_ITEMS} 首曲谱。"));
        }
        for item in &items {
            validate_item_id(&item.item_id)?;
            ensure_length(item.kind, item.bytes)?;
            if score_title(&item.title) != item.title {
                return Err("待发送曲名无效。".into());
            }
        }
        let session = self.session()?.ok_or("当前没有已连接的附近设备。")?;
        let mut progress = session.lock()?;
        session.live(&mut progress)?;
        if session.role != Role::Sender || session.id != session_id {
            return Err("这个附近连接已结束，请重新配对。".into());
        }
        if !matches!(
            progress.phase,
            Phase::PairedIdle | Phase::AwaitingRemoteBatchApproval | Phase::BatchSending
        ) {
            return Err("请先完成两台设备的配对码核验，再选择曲谱发送。".into());
        }
        if !progress.protocol_v2
            && (items.len() != 1
                || !progress.pending_batches.is_empty()
                || !progress.items.is_empty())
        {
            return Err("对方版本较旧，本次连接仅支持发送 1 首曲谱。".into());
        }
        let queued_total: usize = progress
            .pending_batches
            .iter()
            .map(|batch| batch.items.len())
            .sum();
        if queued_total + items.len() > MAX_BATCH_ITEMS {
            return Err(format!("待发送队列最多保留 {MAX_BATCH_ITEMS} 首，请稍候再选。"));
        }
        let batch_id = format!("b-{}", hex(&random_nonce()?[..6]));
        let records = items
            .iter()
            .map(|item| TransferItemRecord {
                item_id: item.item_id.clone(),
                song_id: item.song_id.clone(),
                kind: item.kind,
                title: item.title.clone(),
                bytes: item.bytes,
                transferred: 0,
                status: "queued",
                imported_id: None,
                detail: None,
            })
            .collect();
        session.record_items(&mut progress, records);
        progress.pending_batches.push_back(PendingBatch {
            batch_id: batch_id.clone(),
            items,
        });
        session.refresh_idle_deadline(&mut progress);
        session.changed.notify_all();
        Ok(batch_id)
    }

    /// Abort a queued or currently streaming item on the sender without closing the session.
    pub fn abort_item(&self, session_id: &str, item_id: &str) -> Result<(), String> {
        let session = self.session()?.ok_or("当前没有进行中的附近传输。")?;
        if session.role != Role::Sender {
            return Err("只有发送方可以取消待发条目。".into());
        }
        let mut progress = session.lock()?;
        session.live(&mut progress)?;
        if session.id != session_id {
            return Err("这个附近连接已结束。".into());
        }
        if !progress.items.iter().any(|record| record.item_id == item_id) {
            return Err("未找到对应的发送条目。".into());
        }
        let mut removed_pending = false;
        for batch in &mut progress.pending_batches {
            let before = batch.items.len();
            batch.items.retain(|item| item.item_id != item_id);
            if batch.items.len() != before {
                removed_pending = true;
            }
        }
        progress
            .pending_batches
            .retain(|batch| !batch.items.is_empty());
        if removed_pending {
            if let Some(record) = progress.items.iter_mut().find(|r| r.item_id == item_id) {
                record.status = "aborted";
                record.detail = Some("已取消发送。".into());
            }
        } else {
            progress.abort_item_ids.insert(item_id.to_owned());
        }
        session.changed.notify_all();
        Ok(())
    }

    /// Gracefully disconnect an active paired session.
    pub fn disconnect(&self, session_id: Option<&str>) -> Result<(), String> {
        let Some(session) = self.session()? else {
            return Ok(());
        };
        let mut progress = session.lock()?;
        if let Some(expected) = session_id
            && session.id != expected
        {
            return Ok(());
        }
        if matches!(progress.phase, Phase::Committing) || progress.committing_item {
            return Err("曲谱正在入库，暂不能断开连接。".into());
        }
        if !progress.phase.active() {
            return Ok(());
        }
        progress.disconnect_requested = true;
        progress.pending_batches.clear();
        if matches!(
            progress.phase,
            Phase::PairedIdle | Phase::AwaitingBatchApproval(_)
        ) {
            // Let the worker send FRAME_DISCONNECT cleanly within <= POLL_INTERVAL.
            session.changed.notify_all();
        } else {
            session.stop(&mut progress, Phase::Disconnected);
        }
        Ok(())
    }

    pub fn status(&self) -> Result<NearbyStatus, String> {
        let Some(session) = self.session()? else {
            return Ok(NearbyStatus {
                id: None,
                phase: "idle",
                role: None,
                protocol_v2: false,
                pairing: None,
                offer: None,
                batch_offer: None,
                items: Vec::new(),
                active_item_id: None,
                imported_id: None,
                detail: None,
                bytes_transferred: 0,
                total_bytes: 0,
            });
        };
        let mut progress = session.lock()?;
        session.expire(&mut progress);
        let phase = &progress.phase;
        let active_bytes = session.bytes.load(Ordering::Relaxed);
        let mut items = progress.items.clone();
        if let Some(active_id) = progress.active_item_id.as_deref()
            && let Some(item) = items.iter_mut().find(|entry| entry.item_id == active_id)
            && item.status == "transferring"
        {
            item.transferred = active_bytes;
        }
        Ok(NearbyStatus {
            id: Some(session.id.clone()),
            phase: phase.name(),
            role: Some(if session.role == Role::Sender {
                "sender"
            } else {
                "receiver"
            }),
            protocol_v2: progress.protocol_v2,
            pairing: if let Phase::Pairing(code) | Phase::WaitingForPeer(code) = phase {
                Some(Pairing {
                    id: session.id.clone(),
                    code: code.clone(),
                })
            } else {
                None
            },
            offer: if let Phase::AwaitingApproval(offer) | Phase::Receiving(offer) = phase {
                Some(offer.clone())
            } else {
                None
            },
            batch_offer: if let Phase::AwaitingBatchApproval(offer) = phase {
                Some(offer.clone())
            } else {
                None
            },
            items,
            active_item_id: progress.active_item_id.clone(),
            imported_id: if let Phase::Received(id) = phase {
                Some(id.clone())
            } else {
                None
            },
            detail: if let Phase::Failed(error) = phase {
                Some(error.clone())
            } else {
                None
            },
            bytes_transferred: active_bytes,
            total_bytes: session.total.load(Ordering::Relaxed),
        })
    }

    pub fn suspend_idle_receive(&self) -> Result<(), String> {
        let slot = self.0.lock().map_err(|_| "附近互传会话不可用。")?;
        if let Some(session) = slot.as_ref() {
            let mut progress = session.lock()?;
            session.expire(&mut progress);
            if matches!(progress.phase, Phase::Listening | Phase::Probing(_)) {
                session.stop(&mut progress, Phase::Cancelled);
            } else if progress.phase.active() {
                return Err("已有附近互传进行中。请先完成或断开连接。".into());
            }
        }
        Ok(())
    }

    pub fn cancel(&self) -> Result<(), String> {
        if let Some(session) = self.session()? {
            let mut progress = session.lock()?;
            if matches!(progress.phase, Phase::Committing) || progress.committing_item {
                return Err("曲谱正在入库，暂不能取消。".into());
            }
            if progress.phase.active() {
                progress.disconnect_requested = true;
                progress.pending_batches.clear();
                session.stop(&mut progress, Phase::Cancelled);
            }
        }
        Ok(())
    }

    pub fn confirm(&self, id: &str, peer_code: &str) -> Result<(), String> {
        let session = self.session()?.ok_or("没有等待核对的附近配对。")?;
        let mut progress = session.lock()?;
        session.live(&mut progress)?;
        if session.id != id {
            return Err("配对已换，请重新核对。".into());
        }
        let Phase::Pairing(code) = &progress.phase else {
            return Err(progress.phase.error());
        };
        let entered = peer_code.trim();
        if entered.len() != 8 || !bool::from(code.as_bytes().ct_eq(entered.as_bytes())) {
            let error = "两台设备的配对码不一致，已断开。请重新配对，不要继续传输。".to_owned();
            session.stop(&mut progress, Phase::Failed(error.clone()));
            return Err(error);
        }
        let code = code.clone();
        session.set(&mut progress, Phase::WaitingForPeer(code));
        Ok(())
    }

    /// Validate application format and title, then commit synchronously inside the callback (v1).
    /// The handle is an app-private tempfile at offset zero; it never enters WebView IPC.
    pub fn accept(
        &self,
        id: &str,
        commit: impl FnOnce(&NearbyOffer, &mut File) -> Result<String, String>,
    ) -> Result<String, String> {
        let session = self.session()?.ok_or("没有可接收的附近分享。")?;
        let mut progress = session.lock()?;
        session.live(&mut progress)?;
        let Phase::AwaitingApproval(offer) = &progress.phase else {
            return Err(progress.phase.error());
        };
        if offer.id != id {
            return Err("附近分享已换，请重新确认。".into());
        }
        let offer = offer.clone();
        session.set(&mut progress, Phase::Receiving(offer));
        while matches!(progress.phase, Phase::Receiving(_)) {
            progress = session.wait(progress)?;
        }
        if !matches!(progress.phase, Phase::Verified(..)) {
            return Err(progress.phase.error());
        }
        let Phase::Verified(offer, mut file) =
            std::mem::replace(&mut progress.phase, Phase::Committing)
        else {
            return Err("未收到可导入的数据。".into());
        };
        drop(progress);
        let result = commit(&offer, file.as_file_mut());
        let mut progress = session.lock()?;
        let phase = match &result {
            Ok(id) => Phase::Received(id.clone()),
            Err(error) => Phase::Failed(error.clone()),
        };
        session.set(&mut progress, phase);
        result
    }

    /// Approve a subset (or empty list to decline without disconnecting) of an incoming v2 batch,
    /// committing each verified item synchronously inside `commit` outside any session lock.
    pub fn decide_batch(
        &self,
        session_id: &str,
        batch_id: &str,
        accepted_ids: Vec<String>,
        mut commit: impl FnMut(&NearbyOffer, &mut File) -> Result<String, String>,
    ) -> Result<Vec<BatchItemOutcome>, String> {
        let session = self.session()?.ok_or("没有待确认的附近曲谱批次。")?;
        let mut progress = session.lock()?;
        session.live(&mut progress)?;
        if session.id != session_id {
            return Err("这个附近连接已结束。".into());
        }
        let Phase::AwaitingBatchApproval(offer) = &progress.phase else {
            return Err(progress.phase.error());
        };
        if offer.batch_id != batch_id {
            return Err("待确认的曲谱列表已更新，请重新查看。".into());
        }
        if progress.batch_decision.is_some() {
            return Err("正在处理当前确认，请稍候。".into());
        }
        let requested: HashSet<String> = accepted_ids.into_iter().collect();
        let accepted: Vec<String> = offer
            .items
            .iter()
            .filter(|item| requested.contains(&item.item_id))
            .map(|item| item.item_id.clone())
            .collect();
        let declining = accepted.is_empty();
        progress.batch_decision = Some((batch_id.to_owned(), accepted));
        session.changed.notify_all();
        if declining {
            // Wait briefly for worker to consume the decline and return to PairedIdle.
            while matches!(&progress.phase, Phase::AwaitingBatchApproval(current) if current.batch_id == batch_id)
            {
                progress = session.wait_for(progress, Duration::from_secs(5))?;
                if !progress.phase.active() {
                    break;
                }
            }
            return Ok(Vec::new());
        }

        let mut outcomes = Vec::new();
        loop {
            while progress.pending_commit.is_none()
                && (matches!(&progress.phase, Phase::AwaitingBatchApproval(current) if current.batch_id == batch_id)
                    || matches!(&progress.phase, Phase::BatchReceiving(current) if current == batch_id))
            {
                progress = session.wait_for(progress, Duration::from_millis(250))?;
            }
            if let Some(mut pending) = progress.pending_commit.take() {
                if !progress.phase.active() {
                    if !outcomes.is_empty() {
                        return Ok(outcomes);
                    }
                    return Err(progress.phase.error());
                }
                progress.committing_item = true;
                drop(progress);
                let result = commit(&pending.offer, pending.file.as_file_mut());
                let outcome = match &result {
                    Ok(imported_id) => BatchItemOutcome {
                        item_id: pending.item_id.clone(),
                        imported_id: Some(imported_id.clone()),
                        detail: None,
                    },
                    Err(detail) => BatchItemOutcome {
                        item_id: pending.item_id.clone(),
                        imported_id: None,
                        detail: Some(detail.clone()),
                    },
                };
                outcomes.push(outcome);
                progress = session.lock()?;
                progress.deadline = Instant::now() + TRANSFER_IO_TIMEOUT;
                progress.committing_item = false;
                progress.commit_result = Some((pending.item_id, result));
                session.changed.notify_all();
                continue;
            }
            if matches!(progress.phase, Phase::PairedIdle) {
                return Ok(outcomes);
            }
            if !progress.phase.active() {
                if !outcomes.is_empty() {
                    return Ok(outcomes);
                }
                return Err(progress.phase.error());
            }
            // Another batch already started or phase advanced cleanly.
            return Ok(outcomes);
        }
    }
}

impl Drop for NearbyTransfer {
    fn drop(&mut self) {
        let _ = self.cancel();
    }
}

fn random_nonce() -> Result<[u8; 32], String> {
    let mut nonce = [0; 32];
    SystemRandom::new()
        .fill(&mut nonce)
        .map_err(|_| "无法生成安全的配对挑战。")?;
    Ok(nonce)
}

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|byte| format!("{byte:02x}")).collect()
}

fn parse_pin(value: &str) -> Result<[u8; 32], String> {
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

fn ensure_length(kind: PayloadKind, bytes: u64) -> Result<(), String> {
    if !(1..=kind.max_bytes()).contains(&bytes) {
        return Err(match kind {
            PayloadKind::Score => "单首曲谱必须在 2 MiB 以内。",
            PayloadKind::PracticePack => "含伴奏练琴包必须在 64 MiB 以内。",
        }
        .into());
    }
    Ok(())
}

fn validate_item_id(id: &str) -> Result<(), String> {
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

enum EncryptedStream {
    In(StreamOwned<ServerConnection, TimedStream>),
    Out(StreamOwned<ClientConnection, TimedStream>),
}

impl EncryptedStream {
    fn alpn(&self) -> Option<&[u8]> {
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

    fn control(&mut self, byte: u8) -> io::Result<()> {
        self.write_all(&[byte])?;
        self.flush()
    }

    fn read_control(&mut self) -> io::Result<u8> {
        let mut byte = [0];
        self.read_exact(&mut byte)?;
        Ok(byte[0])
    }

    fn set_deadline(&mut self, deadline: Instant) {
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
struct WireBatchDecision {
    batch_id: String,
    accepted_ids: Vec<String>,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct WireItemStart {
    item_id: String,
    bytes: u64,
    sha256: String,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct WireItemAbort {
    item_id: String,
    reason: Option<String>,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct WireItemResult {
    item_id: String,
    committed: bool,
    imported_id: Option<String>,
    detail: Option<String>,
}

enum PollFrame {
    Timeout,
    Eof,
    Frame(u8, Vec<u8>),
}

fn write_frame(stream: &mut EncryptedStream, kind: u8, payload: &[u8]) -> io::Result<()> {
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

fn write_json_frame<T: Serialize>(
    stream: &mut EncryptedStream,
    kind: u8,
    value: &T,
) -> Result<(), String> {
    let payload = serde_json::to_vec(value).map_err(|_| "无法编码附近传输控制消息。")?;
    write_frame(stream, kind, &payload).map_err(|_| "附近连接已断开。".into())
}

fn try_read_frame(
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

fn read_frame_with_keepalive(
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

fn pairing_code(stream: &mut EncryptedStream, role: Role) -> Result<String, String> {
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

fn wait_for_pair(stream: &mut EncryptedStream, session: &Session) -> Result<(), String> {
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

fn pair(stream: &mut EncryptedStream, session: &Session) -> Result<(), String> {
    let code = pairing_code(stream, session.role)?;
    session.publish(Phase::Pairing(code))?;
    wait_for_pair(stream, session)
}

fn listen(
    listener: TcpListener,
    config: Arc<ServerConfig>,
    subnet: LocalSubnet,
    session: &Session,
) -> Result<EncryptedStream, String> {
    loop {
        session.live(&mut *session.lock()?)?;
        match listener.accept() {
            Ok((socket, peer)) if matches!(peer.ip(), IpAddr::V4(ip) if subnet.permits(ip)) => {
                if let Ok(stream) = probe(socket, Arc::clone(&config), session) {
                    return Ok(stream);
                }
                // Not an interactive transfer yet. Keep the same advertised
                // identity and idle deadline after a dropped or invalid probe.
                session.restore_idle(&mut *session.lock()?);
            }
            Ok(_) => continue,
            Err(error) if error.kind() == io::ErrorKind::WouldBlock => {
                thread::sleep(Duration::from_millis(25))
            }
            Err(_) => return Err("附近监听中断，请重新开启接收。".into()),
        }
    }
}

fn probe(
    socket: TcpStream,
    config: Arc<ServerConfig>,
    session: &Session,
) -> Result<EncryptedStream, String> {
    socket
        .set_nonblocking(false)
        .map_err(|_| "无法读取附近连接。")?;
    let deadline = session.begin_probe(&socket)?;
    let mut timed = TimedStream {
        stream: socket,
        deadline,
    };
    let mut tls = ServerConnection::new(config).map_err(|_| "无法准备附近加密连接。")?;
    while tls.is_handshaking() {
        tls.complete_io(&mut timed)
            .map_err(|_| "附近加密连接失败。")?;
    }
    let alpn = tls.alpn_protocol();
    if alpn != Some(ALPN_V2) && alpn != Some(ALPN_V1) {
        return Err("对方未使用弦笺附近配对协议。".into());
    }
    let mut stream = EncryptedStream::In(StreamOwned::new(tls, timed));
    let code = pairing_code(&mut stream, session.role)?;
    stream.set_deadline(session.finish_probe(code)?);
    Ok(stream)
}

fn dial_with_alpns(
    endpoint: SocketAddrV4,
    pin: [u8; 32],
    alpns: &[&[u8]],
    session: &Session,
) -> Result<EncryptedStream, String> {
    let socket = TcpStream::connect_timeout(&SocketAddr::V4(endpoint), HANDSHAKE)
        .map_err(|_| "连不上接收方，请检查两台设备可互访且接收仍开启。")?;
    let job_deadline = session.set_socket(&socket)?;
    let deadline = job_deadline.min(Instant::now() + HANDSHAKE);
    let mut timed = TimedStream {
        stream: socket,
        deadline,
    };
    let mut tls = if alpns.len() == 1 {
        pinned_client(pin, alpns[0])?
    } else {
        pinned_client_with_alpns(pin, alpns)?
    };
    while tls.is_handshaking() {
        tls.complete_io(&mut timed)
            .map_err(|_| "附近设备身份不匹配或加密连接中断，请重新发现。")?;
    }
    let negotiated = tls.alpn_protocol();
    if !negotiated.is_some_and(|proto| alpns.contains(&proto)) {
        return Err("对方未使用弦笺附近配对协议。".into());
    }
    timed.deadline = job_deadline;
    Ok(EncryptedStream::Out(StreamOwned::new(tls, timed)))
}

fn copy_and_hash(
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

fn write_offer(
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

fn read_offer(stream: &mut impl Read, id: &str) -> Result<(NearbyOffer, [u8; 32]), String> {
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

fn send_v1_payload(
    stream: &mut EncryptedStream,
    kind: PayloadKind,
    title: &str,
    mut file: NamedTempFile,
    item_id: Option<&str>,
    session: &Session,
) -> Result<(), String> {
    let bytes = file
        .as_file()
        .metadata()
        .map_err(|_| "无法读取待发送曲谱。")?
        .len();
    ensure_length(kind, bytes)?;
    session.bytes.store(0, Ordering::Relaxed);
    session.total.store(bytes, Ordering::Relaxed);
    let source = file.as_file_mut();
    source.rewind().map_err(|_| "无法读取待发送曲谱。")?;
    let hash =
        copy_and_hash(source, &mut io::sink(), bytes, None).map_err(|_| "无法校验待发送曲谱。")?;
    source.rewind().map_err(|_| "无法读取待发送曲谱。")?;
    {
        let mut progress = session.lock()?;
        progress.deadline = Instant::now() + TRANSFER_IO_TIMEOUT;
    }
    stream.set_deadline(Instant::now() + TRANSFER_IO_TIMEOUT);
    session.publish(Phase::AwaitingRemoteApproval)?;
    write_offer(stream, kind, title, bytes, hash).map_err(|_| "未能向对方送达曲谱信息。")?;
    if stream.read_control().ok() != Some(READY) {
        return Err("接收方未同意接收，未传送曲谱。".into());
    }
    if let Some(id) = item_id {
        session.update_item(id, "transferring", Some(0), Some(bytes), None, None);
    }
    {
        let mut progress = session.lock()?;
        progress.deadline = Instant::now() + TRANSFER_IO_TIMEOUT;
    }
    stream.set_deadline(Instant::now() + TRANSFER_IO_TIMEOUT);
    session.publish(Phase::Sending)?;
    copy_and_hash(source, stream, bytes, Some(&session.bytes))
        .map_err(|_| "附近传输未完成，未收到对方入库确认。")?;
    let reply = stream
        .write_all(END)
        .and_then(|_| stream.flush())
        .and_then(|_| stream.read_control());
    match reply {
        Ok(COMMITTED) => {
            if let Some(id) = item_id {
                session.update_item(id, "committed", Some(bytes), Some(bytes), None, None);
            }
            session.publish(Phase::Sent)
        }
        Ok(DECLINED) => Err("对方未能导入文件。".into()),
        _ => Err("未收到对方的入库确认。曲谱可能已导入，请让对方先检查曲库再重发。".into()),
    }
}

fn send_v1_direct(
    endpoint: SocketAddrV4,
    pin: [u8; 32],
    kind: PayloadKind,
    title: String,
    file: NamedTempFile,
    session: &Session,
) -> Result<(), String> {
    let mut stream = dial_with_alpns(endpoint, pin, &[ALPN_V1], session)?;
    pair(&mut stream, session)?;
    send_v1_payload(&mut stream, kind, &title, file, None, session)
}

fn send_paired(endpoint: SocketAddrV4, pin: [u8; 32], session: &Session) -> Result<(), String> {
    let mut stream = dial_with_alpns(endpoint, pin, &[ALPN_V2, ALPN_V1], session)?;
    pair(&mut stream, session)?;
    let is_v2 = stream.alpn() == Some(ALPN_V2);
    {
        let mut progress = session.lock()?;
        session.live(&mut progress)?;
        progress.protocol_v2 = is_v2;
        session.refresh_idle_deadline(&mut progress);
        session.set(&mut progress, Phase::PairedIdle);
    }
    if !is_v2 {
        return sender_v1_fallback(&mut stream, session);
    }
    sender_v2_loop(&mut stream, session)
}

fn sender_v1_fallback(stream: &mut EncryptedStream, session: &Session) -> Result<(), String> {
    let batch = loop {
        let mut progress = session.lock()?;
        session.live(&mut progress)?;
        if progress.disconnect_requested {
            session.stop(&mut progress, Phase::Disconnected);
            return Ok(());
        }
        if let Some(batch) = progress.pending_batches.pop_front() {
            break batch;
        }
        drop(session.wait_for(progress, POLL_INTERVAL)?);
    };
    let Some(item) = batch.items.into_iter().next() else {
        return Ok(());
    };
    let item_id = item.item_id.clone();
    session.update_item(&item_id, "offering", None, None, None, None);
    let file = match (item.prepare)() {
        Ok(file) => file,
        Err(error) => {
            session.update_item(&item_id, "failed", None, None, None, Some(error.clone()));
            return Err(error);
        }
    };
    let result = send_v1_payload(stream, item.kind, &item.title, file, Some(&item_id), session);
    if let Err(error) = &result {
        session.update_item(&item_id, "failed", None, None, None, Some(error.clone()));
    }
    result
}

fn sender_v2_loop(stream: &mut EncryptedStream, session: &Session) -> Result<(), String> {
    let mut last_ping_sent = Instant::now();
    let mut last_peer_seen = Instant::now();
    loop {
        let next_batch = {
            let mut progress = session.lock()?;
            session.expire(&mut progress);
            if !progress.phase.active() {
                return Ok(());
            }
            if progress.disconnect_requested {
                drop(progress);
                stream.set_deadline(Instant::now() + HANDSHAKE);
                let _ = write_frame(stream, FRAME_DISCONNECT, &[]);
                let mut progress = session.lock()?;
                session.stop(&mut progress, Phase::Disconnected);
                return Ok(());
            }
            progress.pending_batches.pop_front()
        };

        if let Some(batch) = next_batch {
            sender_v2_run_batch(stream, session, batch)?;
            last_peer_seen = Instant::now();
            last_ping_sent = Instant::now();
            let mut progress = session.lock()?;
            if progress.disconnect_requested {
                drop(progress);
                stream.set_deadline(Instant::now() + HANDSHAKE);
                let _ = write_frame(stream, FRAME_DISCONNECT, &[]);
                let mut progress = session.lock()?;
                session.stop(&mut progress, Phase::Disconnected);
                return Ok(());
            }
            if progress.phase.active() {
                progress.active_item_id = None;
                session.bytes.store(0, Ordering::Relaxed);
                session.total.store(0, Ordering::Relaxed);
                session.refresh_idle_deadline(&mut progress);
                session.set(&mut progress, Phase::PairedIdle);
            }
            continue;
        }

        if last_ping_sent.elapsed() >= HEARTBEAT_INTERVAL {
            stream.set_deadline(Instant::now() + HANDSHAKE);
            if write_frame(stream, FRAME_PING, &[]).is_err() {
                return Err("对方已离开附近或连接中断。".into());
            }
            last_ping_sent = Instant::now();
        }
        if last_peer_seen.elapsed() >= HEARTBEAT_TIMEOUT {
            return Err("对方长时间无响应，连接已断开。".into());
        }

        match try_read_frame(stream, POLL_INTERVAL, Instant::now() + HANDSHAKE)? {
            PollFrame::Timeout => {}
            PollFrame::Eof | PollFrame::Frame(FRAME_DISCONNECT, _) => {
                let mut progress = session.lock()?;
                session.stop(&mut progress, Phase::Disconnected);
                return Ok(());
            }
            PollFrame::Frame(FRAME_PING, _) => {
                last_peer_seen = Instant::now();
                stream.set_deadline(Instant::now() + HANDSHAKE);
                let _ = write_frame(stream, FRAME_PONG, &[]);
            }
            PollFrame::Frame(FRAME_PONG, _) => {
                last_peer_seen = Instant::now();
            }
            PollFrame::Frame(_, _) => {
                return Err("收到意外的附近传输消息，连接已断开。".into());
            }
        }
    }
}

fn sender_v2_run_batch(
    stream: &mut EncryptedStream,
    session: &Session,
    batch: PendingBatch,
) -> Result<(), String> {
    let offer = BatchOffer {
        batch_id: batch.batch_id.clone(),
        items: batch
            .items
            .iter()
            .map(|item| BatchOfferItem {
                item_id: item.item_id.clone(),
                kind: item.kind,
                title: item.title.clone(),
                bytes: item.bytes,
            })
            .collect(),
    };
    for item in &batch.items {
        session.update_item(&item.item_id, "offering", None, None, None, None);
    }
    session.publish(Phase::AwaitingRemoteBatchApproval)?;
    stream.set_deadline(Instant::now() + HANDSHAKE);
    write_json_frame(stream, FRAME_BATCH_OFFER, &offer)?;

    let decision_deadline = Instant::now() + LIFETIME;
    let Some((kind, payload)) = read_frame_with_keepalive(stream, session, decision_deadline)?
    else {
        let mut progress = session.lock()?;
        if progress.phase.active() {
            session.stop(&mut progress, Phase::Disconnected);
        }
        return Ok(());
    };
    if kind != FRAME_BATCH_DECISION {
        return Err("对方返回了意外的确认消息。".into());
    }
    let decision: WireBatchDecision =
        serde_json::from_slice(&payload).map_err(|_| "无法解析对方的接收确认。")?;
    if decision.batch_id != batch.batch_id {
        return Err("对方的批次确认不匹配。".into());
    }
    let accepted_set: HashSet<String> = decision.accepted_ids.into_iter().collect();
    let mut accepted_items = Vec::new();
    for item in batch.items {
        if accepted_set.contains(&item.item_id) {
            accepted_items.push(item);
        } else {
            session.update_item(
                &item.item_id,
                "declined",
                None,
                None,
                None,
                Some("对方已拒收。".into()),
            );
        }
    }
    if accepted_items.is_empty() {
        return Ok(());
    }

    session.publish(Phase::BatchSending)?;
    for item in accepted_items {
        sender_v2_send_item(stream, session, item)?;
        if session
            .lock()
            .is_ok_and(|progress| progress.disconnect_requested || !progress.phase.active())
        {
            return Ok(());
        }
    }
    Ok(())
}

fn sender_v2_send_item(
    stream: &mut EncryptedStream,
    session: &Session,
    item: QueuedSendItem,
) -> Result<(), String> {
    let item_id = item.item_id.clone();
    let should_abort = || {
        session
            .lock()
            .is_ok_and(|progress| progress.abort_item_ids.contains(&item_id))
    };
    let send_abort = |stream: &mut EncryptedStream, reason: String| -> Result<(), String> {
        stream.set_deadline(Instant::now() + HANDSHAKE);
        write_json_frame(
            stream,
            FRAME_ITEM_ABORT,
            &WireItemAbort {
                item_id: item_id.clone(),
                reason: Some(reason.clone()),
            },
        )?;
        let result_deadline = Instant::now() + Duration::from_secs(15);
        match read_frame_with_keepalive(stream, session, result_deadline)? {
            Some((FRAME_ITEM_RESULT, _)) => Ok(()),
            None => {
                if let Ok(mut progress) = session.lock()
                    && progress.phase.active()
                {
                    session.stop(&mut progress, Phase::Disconnected);
                }
                Ok(())
            }
            Some(_) => Err("对方返回了意外的取消确认消息。".into()),
        }
    };

    if should_abort() {
        send_abort(stream, "已取消发送。".into())?;
        session.update_item(&item_id, "aborted", None, None, None, Some("已取消发送。".into()));
        return Ok(());
    }

    let mut staged = match (item.prepare)() {
        Ok(file) => file,
        Err(error) => {
            send_abort(stream, error.clone())?;
            session.update_item(&item_id, "failed", None, None, None, Some(error));
            return Ok(());
        }
    };
    let source = staged.as_file_mut();
    let actual_bytes = source
        .metadata()
        .map_err(|_| "无法读取待发送曲谱。")?
        .len();
    if let Err(error) = ensure_length(item.kind, actual_bytes) {
        send_abort(stream, error.clone())?;
        session.update_item(&item_id, "failed", None, None, None, Some(error));
        return Ok(());
    }
    source.rewind().map_err(|_| "无法读取待发送曲谱。")?;
    let hash = copy_and_hash(source, &mut io::sink(), actual_bytes, None)
        .map_err(|_| "无法校验待发送曲谱。")?;
    source.rewind().map_err(|_| "无法读取待发送曲谱。")?;

    {
        let mut progress = session.lock()?;
        progress.active_item_id = Some(item_id.clone());
        progress.deadline = Instant::now() + TRANSFER_IO_TIMEOUT;
    }
    session.bytes.store(0, Ordering::Relaxed);
    session.total.store(actual_bytes, Ordering::Relaxed);
    session.update_item(
        &item_id,
        "transferring",
        Some(0),
        Some(actual_bytes),
        None,
        None,
    );

    stream.set_deadline(Instant::now() + TRANSFER_IO_TIMEOUT);
    write_json_frame(
        stream,
        FRAME_ITEM_START,
        &WireItemStart {
            item_id: item_id.clone(),
            bytes: actual_bytes,
            sha256: hex(&hash),
        },
    )?;

    let mut buffer = [0u8; BUFFER_BYTES];
    let mut sent = 0u64;
    let mut last_deadline_refresh = Instant::now();
    while sent < actual_bytes {
        if should_abort() {
            drop(staged);
            send_abort(stream, "已取消发送。".into())?;
            session.update_item(
                &item_id,
                "aborted",
                Some(sent),
                Some(actual_bytes),
                None,
                Some("已取消发送。".into()),
            );
            return Ok(());
        }
        let chunk_size = (actual_bytes - sent).min(BUFFER_BYTES as u64) as usize;
        source
            .read_exact(&mut buffer[..chunk_size])
            .map_err(|_| "读取待发送文件失败。")?;
        let now = Instant::now();
        stream.set_deadline(now + TRANSFER_IO_TIMEOUT);
        if now.duration_since(last_deadline_refresh) >= Duration::from_secs(5) {
            if let Ok(mut progress) = session.lock() {
                progress.deadline = now + TRANSFER_IO_TIMEOUT;
            }
            last_deadline_refresh = now;
        }
        write_frame(stream, FRAME_DATA_CHUNK, &buffer[..chunk_size])
            .map_err(|_| "附近传输中断，未收到对方入库确认。")?;
        sent += chunk_size as u64;
        session.bytes.store(sent, Ordering::Relaxed);
    }
    drop(staged);

    stream.set_deadline(Instant::now() + HANDSHAKE);
    write_frame(stream, FRAME_ITEM_END, &[]).map_err(|_| "附近传输未完整结束。")?;

    let result_deadline = Instant::now() + TRANSFER_IO_TIMEOUT;
    if let Ok(mut progress) = session.lock() {
        progress.deadline = result_deadline;
    }
    let Some((kind, payload)) = read_frame_with_keepalive(stream, session, result_deadline)? else {
        return Err("未收到对方的入库确认。曲谱可能已导入，请让对方检查曲库。".into());
    };
    if kind != FRAME_ITEM_RESULT {
        return Err("对方返回了意外的入库确认消息。".into());
    }
    let result: WireItemResult =
        serde_json::from_slice(&payload).map_err(|_| "无法解析对方的入库确认。")?;
    if result.item_id != item_id {
        return Err("对方的入库确认条目不匹配。".into());
    }
    if result.committed {
        session.update_item(
            &item_id,
            "committed",
            Some(actual_bytes),
            Some(actual_bytes),
            result.imported_id,
            None,
        );
    } else {
        let detail = result
            .detail
            .map(|text| sanitize_peer_text(&text))
            .filter(|text| !text.is_empty())
            .or_else(|| Some("对方未能导入这首曲谱。".into()));
        session.update_item(
            &item_id,
            "failed",
            Some(actual_bytes),
            Some(actual_bytes),
            None,
            detail,
        );
    }
    Ok(())
}

fn receive(
    listener: TcpListener,
    config: Arc<ServerConfig>,
    subnet: LocalSubnet,
    scratch: &Path,
    session: &Session,
) -> Result<(), String> {
    let mut stream = listen(listener, config, subnet, session)?;
    wait_for_pair(&mut stream, session)?;
    if stream.alpn() == Some(ALPN_V2) {
        {
            let mut progress = session.lock()?;
            session.live(&mut progress)?;
            progress.protocol_v2 = true;
            session.refresh_idle_deadline(&mut progress);
            session.set(&mut progress, Phase::PairedIdle);
        }
        return receive_v2_loop(&mut stream, scratch, session);
    }
    receive_v1(&mut stream, scratch, session)
}

fn receive_v1(
    stream: &mut EncryptedStream,
    scratch: &Path,
    session: &Session,
) -> Result<(), String> {
    let (offer, hash) = read_offer(stream, &session.id)?;
    session.total.store(offer.bytes, Ordering::Relaxed);
    session.publish(Phase::AwaitingApproval(offer.clone()))?;
    let mut progress = session.lock()?;
    while matches!(progress.phase, Phase::AwaitingApproval(_)) {
        progress = session.wait(progress)?;
    }
    if !matches!(progress.phase, Phase::Receiving(_)) {
        return Err(progress.phase.error());
    }
    progress.deadline = Instant::now() + TRANSFER_IO_TIMEOUT;
    drop(progress);

    let mut staged = tempfile::Builder::new()
        .prefix("incoming-")
        .tempfile_in(scratch)
        .map_err(|_| "无法准备接收文件，请检查应用存储空间。")?;
    stream.set_deadline(Instant::now() + TRANSFER_IO_TIMEOUT);
    stream
        .control(READY)
        .map_err(|_| "对方已断开，未接收文件。")?;
    let result = (|| -> Result<(), String> {
        let actual = copy_and_hash(
            stream,
            staged.as_file_mut(),
            offer.bytes,
            Some(&session.bytes),
        )
        .map_err(|_| "附近传输未完成，未导入。")?;
        let mut end = [0; 4];
        stream
            .read_exact(&mut end)
            .map_err(|_| "发送端没有完整结束文件传输。")?;
        if &end != END || !bool::from(actual.ct_eq(&hash)) {
            return Err("收到的文件未通过完整性校验，未导入。".into());
        }
        staged
            .as_file_mut()
            .flush()
            .and_then(|_| staged.as_file_mut().rewind())
            .map_err(|_| "无法读取已接收文件。")?;
        Ok(())
    })();
    if let Err(error) = result {
        let _ = stream.control(DECLINED);
        return Err(error);
    }
    session.publish(Phase::Verified(offer, staged))?;

    let mut progress = session.lock()?;
    while matches!(progress.phase, Phase::Verified(..) | Phase::Committing) {
        if Instant::now() >= progress.deadline {
            // Local commit cannot be revoked once started, but the network
            // wait is bounded even if the final storage call is still running.
            session.expire(&mut progress);
            return Ok(());
        }
        progress = session.wait(progress)?;
    }
    let answer = match progress.phase {
        Phase::Received(_) => COMMITTED,
        Phase::Failed(_) => DECLINED,
        _ => return Ok(()),
    };
    drop(progress);
    let _ = stream.control(answer);
    Ok(())
}

fn sanitize_peer_text(text: &str) -> String {
    text.trim()
        .chars()
        .filter(|ch| !ch.is_control())
        .take(256)
        .collect()
}

fn validate_batch_offer(offer: &BatchOffer) -> Result<(), String> {
    validate_item_id(&offer.batch_id)?;
    if offer.items.is_empty() || offer.items.len() > MAX_BATCH_ITEMS {
        return Err("收到的曲谱批次数量超出允许范围。".into());
    }
    let mut seen = HashSet::with_capacity(offer.items.len());
    for item in &offer.items {
        validate_item_id(&item.item_id)?;
        if !seen.insert(item.item_id.as_str()) {
            return Err("收到的曲谱批次中存在重复条目。".into());
        }
        ensure_length(item.kind, item.bytes)?;
        if item.title.is_empty()
            || item.title.len() > MAX_TITLE_BYTES
            || item.title != score_title(&item.title)
        {
            return Err("收到无效的曲名，已拒绝该批次。".into());
        }
    }
    Ok(())
}

fn receive_v2_loop(
    stream: &mut EncryptedStream,
    scratch: &Path,
    session: &Session,
) -> Result<(), String> {
    let mut last_peer_seen = Instant::now();
    loop {
        {
            let mut progress = session.lock()?;
            session.expire(&mut progress);
            if !progress.phase.active() {
                return Ok(());
            }
            if progress.disconnect_requested {
                drop(progress);
                stream.set_deadline(Instant::now() + HANDSHAKE);
                let _ = write_frame(stream, FRAME_DISCONNECT, &[]);
                let mut progress = session.lock()?;
                session.stop(&mut progress, Phase::Disconnected);
                return Ok(());
            }
        }
        if last_peer_seen.elapsed() >= HEARTBEAT_TIMEOUT {
            return Err("对方长时间无响应，连接已断开。".into());
        }
        match try_read_frame(stream, POLL_INTERVAL, Instant::now() + HANDSHAKE)? {
            PollFrame::Timeout => {}
            PollFrame::Eof | PollFrame::Frame(FRAME_DISCONNECT, _) => {
                let mut progress = session.lock()?;
                session.stop(&mut progress, Phase::Disconnected);
                return Ok(());
            }
            PollFrame::Frame(FRAME_PING, _) => {
                last_peer_seen = Instant::now();
                stream.set_deadline(Instant::now() + HANDSHAKE);
                let _ = write_frame(stream, FRAME_PONG, &[]);
            }
            PollFrame::Frame(FRAME_PONG, _) => {
                last_peer_seen = Instant::now();
            }
            PollFrame::Frame(FRAME_BATCH_OFFER, payload) => {
                let offer: BatchOffer =
                    serde_json::from_slice(&payload).map_err(|_| "收到无法识别的曲谱清单。")?;
                validate_batch_offer(&offer)?;
                receive_v2_handle_batch(stream, scratch, session, offer)?;
                last_peer_seen = Instant::now();
                let mut progress = session.lock()?;
                if progress.disconnect_requested {
                    drop(progress);
                    stream.set_deadline(Instant::now() + HANDSHAKE);
                    let _ = write_frame(stream, FRAME_DISCONNECT, &[]);
                    let mut progress = session.lock()?;
                    session.stop(&mut progress, Phase::Disconnected);
                    return Ok(());
                }
                if progress.phase.active() {
                    progress.active_item_id = None;
                    session.bytes.store(0, Ordering::Relaxed);
                    session.total.store(0, Ordering::Relaxed);
                    session.refresh_idle_deadline(&mut progress);
                    session.set(&mut progress, Phase::PairedIdle);
                }
            }
            PollFrame::Frame(_, _) => {
                return Err("收到意外的附近传输消息，连接已断开。".into());
            }
        }
    }
}

fn receive_v2_handle_batch(
    stream: &mut EncryptedStream,
    scratch: &Path,
    session: &Session,
    offer: BatchOffer,
) -> Result<(), String> {
    {
        let mut progress = session.lock()?;
        session.live(&mut progress)?;
        progress.deadline = Instant::now() + LIFETIME;
        progress.batch_decision = None;
        let records = offer
            .items
            .iter()
            .map(|item| TransferItemRecord {
                item_id: item.item_id.clone(),
                song_id: None,
                kind: item.kind,
                title: item.title.clone(),
                bytes: item.bytes,
                transferred: 0,
                status: "offering",
                imported_id: None,
                detail: None,
            })
            .collect();
        session.record_items(&mut progress, records);
        session.set(&mut progress, Phase::AwaitingBatchApproval(offer.clone()));
    }

    let accepted_ids = loop {
        {
            let mut progress = session.lock()?;
            session.expire(&mut progress);
            if !progress.phase.active() {
                return Ok(());
            }
            if progress.disconnect_requested {
                drop(progress);
                stream.set_deadline(Instant::now() + HANDSHAKE);
                let _ = write_frame(stream, FRAME_DISCONNECT, &[]);
                let mut progress = session.lock()?;
                session.stop(&mut progress, Phase::Disconnected);
                return Ok(());
            }
            if let Some((batch_id, accepted)) = progress.batch_decision.take()
                && batch_id == offer.batch_id
            {
                break accepted;
            }
        }
        match try_read_frame(stream, POLL_INTERVAL, Instant::now() + HANDSHAKE)? {
            PollFrame::Timeout | PollFrame::Frame(FRAME_PONG, _) => {}
            PollFrame::Frame(FRAME_PING, _) => {
                stream.set_deadline(Instant::now() + HANDSHAKE);
                let _ = write_frame(stream, FRAME_PONG, &[]);
            }
            PollFrame::Eof | PollFrame::Frame(FRAME_DISCONNECT, _) => {
                let mut progress = session.lock()?;
                if progress.phase.active() {
                    session.stop(&mut progress, Phase::Disconnected);
                }
                return Ok(());
            }
            PollFrame::Frame(_, _) => return Err("等待确认期间收到无效控制消息。".into()),
        }
    };

    let accepted_set: HashSet<&str> = accepted_ids.iter().map(String::as_str).collect();
    for item in &offer.items {
        if !accepted_set.contains(item.item_id.as_str()) {
            session.update_item(
                &item.item_id,
                "declined",
                None,
                None,
                None,
                Some("已拒收。".into()),
            );
        } else {
            session.update_item(&item.item_id, "queued", None, None, None, None);
        }
    }

    stream.set_deadline(Instant::now() + HANDSHAKE);
    write_json_frame(
        stream,
        FRAME_BATCH_DECISION,
        &WireBatchDecision {
            batch_id: offer.batch_id.clone(),
            accepted_ids: accepted_ids.clone(),
        },
    )?;

    if accepted_ids.is_empty() {
        return Ok(());
    }

    session.publish(Phase::BatchReceiving(offer.batch_id.clone()))?;
    let by_id: HashMap<&str, &BatchOfferItem> = offer
        .items
        .iter()
        .map(|item| (item.item_id.as_str(), item))
        .collect();

    for item_id in accepted_ids {
        let Some(item) = by_id.get(item_id.as_str()).copied() else {
            continue;
        };
        receive_v2_item(stream, scratch, session, item)?;
        if session
            .lock()
            .is_ok_and(|progress| progress.disconnect_requested || !progress.phase.active())
        {
            return Ok(());
        }
    }
    Ok(())
}

fn receive_v2_item(
    stream: &mut EncryptedStream,
    scratch: &Path,
    session: &Session,
    offered: &BatchOfferItem,
) -> Result<(), String> {
    {
        let mut progress = session.lock()?;
        progress.active_item_id = Some(offered.item_id.clone());
        progress.deadline = Instant::now() + TRANSFER_IO_TIMEOUT;
    }
    session.bytes.store(0, Ordering::Relaxed);
    session.total.store(offered.bytes, Ordering::Relaxed);
    session.update_item(&offered.item_id, "transferring", Some(0), None, None, None);

    let start_deadline = Instant::now() + TRANSFER_IO_TIMEOUT;
    let Some((frame_kind, payload)) = read_frame_with_keepalive(stream, session, start_deadline)?
    else {
        return Err("发送方已断开连接。".into());
    };
    if frame_kind == FRAME_ITEM_ABORT {
        let abort: WireItemAbort = serde_json::from_slice(&payload).unwrap_or(WireItemAbort {
            item_id: offered.item_id.clone(),
            reason: Some("对方已取消此首。".into()),
        });
        let detail = abort
            .reason
            .map(|text| sanitize_peer_text(&text))
            .filter(|text| !text.is_empty())
            .unwrap_or_else(|| "对方已取消此首。".into());
        session.update_item(
            &offered.item_id,
            "aborted",
            None,
            None,
            None,
            Some(detail.clone()),
        );
        stream.set_deadline(Instant::now() + HANDSHAKE);
        write_json_frame(
            stream,
            FRAME_ITEM_RESULT,
            &WireItemResult {
                item_id: offered.item_id.clone(),
                committed: false,
                imported_id: None,
                detail: Some(detail),
            },
        )?;
        return Ok(());
    }
    if frame_kind != FRAME_ITEM_START {
        return Err("附近传输帧顺序无效。".into());
    }
    let start: WireItemStart =
        serde_json::from_slice(&payload).map_err(|_| "无法解析待接收曲谱头信息。")?;
    if start.item_id != offered.item_id {
        return Err("接收条目与已确认清单不一致。".into());
    }
    ensure_length(offered.kind, start.bytes)?;
    let max_expected = offered
        .bytes
        .saturating_add(OFFER_SIZE_SLACK_BYTES)
        .min(offered.kind.max_bytes());
    if start.bytes > max_expected {
        return Err("实际文件大小超出确认接收时显示的范围。".into());
    }
    let expected_hash = parse_pin(&start.sha256)?;
    session.total.store(start.bytes, Ordering::Relaxed);
    session.update_item(
        &offered.item_id,
        "transferring",
        Some(0),
        Some(start.bytes),
        None,
        None,
    );

    let mut staged = tempfile::Builder::new()
        .prefix("incoming-")
        .tempfile_in(scratch)
        .map_err(|_| "无法准备接收文件，请检查应用存储空间。")?;
    let mut hash = digest::Context::new(&digest::SHA256);
    let mut received = 0u64;
    let mut transfer_deadline = Instant::now() + TRANSFER_IO_TIMEOUT;
    let mut last_deadline_refresh = Instant::now();
    if let Ok(mut progress) = session.lock() {
        progress.deadline = transfer_deadline;
    }
    loop {
        let Some((kind, chunk)) =
            read_frame_with_keepalive(stream, session, transfer_deadline)?
        else {
            return Err("附近传输未完成，未导入。".into());
        };
        match kind {
            FRAME_DATA_CHUNK => {
                if chunk.is_empty() || received.saturating_add(chunk.len() as u64) > start.bytes {
                    return Err("收到的文件大小超出声明长度，未导入。".into());
                }
                staged
                    .as_file_mut()
                    .write_all(&chunk)
                    .map_err(|_| "写入临时接收文件失败。")?;
                hash.update(&chunk);
                received += chunk.len() as u64;
                session.bytes.store(received, Ordering::Relaxed);
                let now = Instant::now();
                transfer_deadline = now + TRANSFER_IO_TIMEOUT;
                if now.duration_since(last_deadline_refresh) >= Duration::from_secs(5) {
                    if let Ok(mut progress) = session.lock() {
                        progress.deadline = transfer_deadline;
                    }
                    last_deadline_refresh = now;
                }
            }
            FRAME_ITEM_ABORT => {
                let abort: WireItemAbort =
                    serde_json::from_slice(&chunk).unwrap_or(WireItemAbort {
                        item_id: offered.item_id.clone(),
                        reason: Some("对方已取消此首。".into()),
                    });
                let detail = abort
                    .reason
                    .map(|text| sanitize_peer_text(&text))
                    .filter(|text| !text.is_empty())
                    .unwrap_or_else(|| "对方已取消此首。".into());
                drop(staged);
                session.update_item(
                    &offered.item_id,
                    "aborted",
                    Some(received),
                    Some(start.bytes),
                    None,
                    Some(detail.clone()),
                );
                stream.set_deadline(Instant::now() + HANDSHAKE);
                write_json_frame(
                    stream,
                    FRAME_ITEM_RESULT,
                    &WireItemResult {
                        item_id: offered.item_id.clone(),
                        committed: false,
                        imported_id: None,
                        detail: Some(detail),
                    },
                )?;
                return Ok(());
            }
            FRAME_ITEM_END => break,
            _ => return Err("接收过程中收到无效消息。".into()),
        }
    }

    let mut actual_hash = [0u8; 32];
    actual_hash.copy_from_slice(hash.finish().as_ref());
    if received != start.bytes || !bool::from(actual_hash.ct_eq(&expected_hash)) {
        drop(staged);
        let detail = "收到的文件未通过完整性校验，未导入。".to_owned();
        session.update_item(
            &offered.item_id,
            "failed",
            Some(received),
            Some(start.bytes),
            None,
            Some(detail.clone()),
        );
        stream.set_deadline(Instant::now() + HANDSHAKE);
        write_json_frame(
            stream,
            FRAME_ITEM_RESULT,
            &WireItemResult {
                item_id: offered.item_id.clone(),
                committed: false,
                imported_id: None,
                detail: Some(detail),
            },
        )?;
        return Ok(());
    }

    staged
        .as_file_mut()
        .flush()
        .and_then(|_| staged.as_file_mut().rewind())
        .map_err(|_| "无法读取已接收文件。")?;

    let item_offer = NearbyOffer {
        id: offered.item_id.clone(),
        kind: offered.kind,
        title: offered.title.clone(),
        bytes: start.bytes,
    };

    let commit_result = {
        let mut progress = session.lock()?;
        progress.commit_result = None;
        progress.pending_commit = Some(PendingCommit {
            item_id: offered.item_id.clone(),
            offer: item_offer,
            file: staged,
        });
        session.changed.notify_all();
        loop {
            if let Some((done_id, result)) = progress.commit_result.take()
                && done_id == offered.item_id
            {
                break result;
            }
            if !progress.phase.active() {
                return Ok(());
            }
            progress = session.wait_for(progress, Duration::from_millis(250))?;
        }
    };

    let wire_result = match commit_result {
        Ok(imported_id) => {
            session.update_item(
                &offered.item_id,
                "committed",
                Some(start.bytes),
                Some(start.bytes),
                Some(imported_id.clone()),
                None,
            );
            WireItemResult {
                item_id: offered.item_id.clone(),
                committed: true,
                imported_id: Some(imported_id),
                detail: None,
            }
        }
        Err(detail) => {
            session.update_item(
                &offered.item_id,
                "failed",
                Some(start.bytes),
                Some(start.bytes),
                None,
                Some(detail.clone()),
            );
            WireItemResult {
                item_id: offered.item_id.clone(),
                committed: false,
                imported_id: None,
                detail: Some(detail),
            }
        }
    };

    stream.set_deadline(Instant::now() + HANDSHAKE);
    write_json_frame(stream, FRAME_ITEM_RESULT, &wire_result)?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use std::{fs, thread};
    use stringnote_score::{BackingMetadata, PracticePack};

    const HOST: Ipv4Addr = Ipv4Addr::LOCALHOST;
    const MASK: Ipv4Addr = Ipv4Addr::new(255, 0, 0, 0);

    fn until(engine: &NearbyTransfer, phase: &str) -> NearbyStatus {
        let end = Instant::now() + Duration::from_secs(6);
        loop {
            let status = engine.status().unwrap();
            if status.phase == phase {
                return status;
            }
            assert!(
                !matches!(status.phase, "failed" | "cancelled" | "expired"),
                "{status:?}"
            );
            assert!(
                Instant::now() < end,
                "waiting for {phase}, last status {status:?}"
            );
            thread::sleep(Duration::from_millis(5));
        }
    }

    fn wait_cleanup(path: &Path) {
        let end = Instant::now() + Duration::from_secs(3);
        while fs::read_dir(path).unwrap().next().is_some() {
            assert!(
                Instant::now() < end,
                "staged transfer file was not cleaned up"
            );
            thread::sleep(Duration::from_millis(5));
        }
    }

    fn outgoing(directory: &Path, data: &[u8]) -> NamedTempFile {
        let mut file = NamedTempFile::new_in(directory).unwrap();
        file.write_all(data).unwrap();
        file.flush().unwrap();
        file
    }

    fn match_pair(sender: &NearbyTransfer, receiver: &NearbyTransfer) -> (Pairing, Pairing) {
        let a = until(sender, "pairing").pairing.unwrap();
        let b = until(receiver, "pairing").pairing.unwrap();
        assert_eq!(a.code, b.code);
        assert_eq!(a.code.len(), 8);
        (a, b)
    }

    #[test]
    fn nearby_probe_does_not_refresh_idle_but_valid_near_expiry_connection_gets_its_own_window() {
        let socket = TcpListener::bind((HOST, 0)).unwrap();
        let _client = TcpStream::connect(socket.local_addr().unwrap()).unwrap();
        let (socket, _) = socket.accept().unwrap();
        let session = Session::new("receiver-test".into(), Role::Receiver, Phase::Listening, 0);
        let idle_deadline = session.lock().unwrap().deadline;
        let probe_deadline = session.begin_probe(&socket).unwrap();
        assert!(probe_deadline <= Instant::now() + HANDSHAKE);
        {
            let mut progress = session.lock().unwrap();
            assert_eq!(progress.phase.name(), "listening");
            session.restore_idle(&mut progress);
            assert_eq!(
                progress.deadline, idle_deadline,
                "failed probe must not renew idle advert"
            );
            assert!(matches!(progress.phase, Phase::Listening));
        }

        let second_socket = TcpListener::bind((HOST, 0)).unwrap();
        let _client = TcpStream::connect(second_socket.local_addr().unwrap()).unwrap();
        let (socket, _) = second_socket.accept().unwrap();
        session.begin_probe(&socket).unwrap();
        {
            let mut progress = session.lock().unwrap();
            // Model an idle deadline that elapsed during an already accepted
            // probe without needing to sleep or shortening its TLS deadline.
            progress.phase = Phase::Probing(Instant::now());
            session.expire(&mut progress);
            assert!(matches!(progress.phase, Phase::Probing(_)));
        }
        let job_deadline = session.finish_probe("01234567".into()).unwrap();
        assert!(job_deadline > Instant::now() + HANDSHAKE);
        assert!(job_deadline <= Instant::now() + LIFETIME);
        assert!(matches!(session.lock().unwrap().phase, Phase::Pairing(_)));
    }

    #[test]
    fn nearby_score_and_practice_pack_need_two_explicit_confirms_and_commit_before_ack() {
        for kind in [PayloadKind::Score, PayloadKind::PracticePack] {
            let receiver = NearbyTransfer::default();
            let sender = NearbyTransfer::default();
            let incoming_dir = tempfile::tempdir().unwrap();
            let outgoing_dir = tempfile::tempdir().unwrap();
            let score = json!({"Title":"Real fixture","Lines":[{"Text":"test"}]});
            let audio = b"RIFF\0\0\0\0WAVEfixture";
            let bytes = if kind == PayloadKind::Score {
                serde_json::to_vec(&score).unwrap()
            } else {
                PracticePack {
                    score: serde_json::from_value(score.clone()).unwrap(),
                    backing: Some(BackingMetadata {
                        audio_entry: "audio/fixture.wav".into(),
                        ..BackingMetadata::default()
                    }),
                    audio: Some(audio.to_vec()),
                }
                .into_archive()
                .unwrap()
            };
            let endpoint = receiver
                .start_receive(HOST, MASK, incoming_dir.path().into())
                .unwrap();
            sender
                .start_send(
                    SocketAddrV4::new(HOST, endpoint.port),
                    &endpoint.fingerprint,
                    kind,
                    "Real fixture",
                    outgoing(outgoing_dir.path(), &bytes),
                )
                .unwrap();
            let (a, b) = match_pair(&sender, &receiver);
            assert!(
                receiver.suspend_idle_receive().is_err(),
                "must not suspend an active pairing"
            );
            assert!(
                receiver
                    .accept(&b.id, |_, _| panic!("payload before two approvals"))
                    .is_err()
            );
            sender.confirm(&a.id, &b.code).unwrap();
            assert_eq!(sender.status().unwrap().phase, "waitingForPeer");
            assert!(receiver.status().unwrap().offer.is_none());
            assert_eq!(receiver.status().unwrap().bytes_transferred, 0);
            receiver.confirm(&b.id, &a.code).unwrap();
            let offer = until(&receiver, "awaitingApproval").offer.unwrap();
            assert_eq!(
                (offer.title.as_str(), offer.kind, offer.bytes),
                ("Real fixture", kind, bytes.len() as u64)
            );
            assert_eq!(sender.status().unwrap().bytes_transferred, 0);
            assert_eq!(
                receiver
                    .accept(&offer.id, |offer, file| {
                        assert_eq!(sender.status().unwrap().phase, "sending");
                        assert_eq!(offer.kind, kind);
                        let mut actual = Vec::new();
                        file.read_to_end(&mut actual).unwrap();
                        assert_eq!(actual, bytes);
                        if kind == PayloadKind::PracticePack {
                            file.rewind().unwrap();
                            assert_eq!(
                                PracticePack::read(file).unwrap().audio.as_deref(),
                                Some(audio.as_slice())
                            );
                        }
                        Ok("isolated-id".into())
                    })
                    .unwrap(),
                "isolated-id"
            );
            assert_eq!(until(&sender, "sent").bytes_transferred, bytes.len() as u64);
            assert_eq!(
                until(&receiver, "received").imported_id.as_deref(),
                Some("isolated-id")
            );
            wait_cleanup(incoming_dir.path());
            wait_cleanup(outgoing_dir.path());
        }
    }

    #[test]
    fn nearby_wrong_code_aborts_and_idle_receiver_can_be_suspended() {
        let receiver = NearbyTransfer::default();
        let sender = NearbyTransfer::default();
        let scratch = tempfile::tempdir().unwrap();
        receiver
            .start_receive(HOST, MASK, scratch.path().into())
            .unwrap();
        receiver.suspend_idle_receive().unwrap();
        assert_eq!(receiver.status().unwrap().phase, "cancelled");
        let endpoint = receiver
            .start_receive(HOST, MASK, scratch.path().into())
            .unwrap();
        sender
            .start_send(
                SocketAddrV4::new(HOST, endpoint.port),
                &endpoint.fingerprint,
                PayloadKind::Score,
                "Fixture",
                outgoing(scratch.path(), b"test"),
            )
            .unwrap();
        let (a, b) = match_pair(&sender, &receiver);
        assert!(sender.confirm("unrelated-offer", &b.code).is_err());
        let mut wrong = b.code;
        wrong.replace_range(..1, if wrong.starts_with('0') { "1" } else { "0" });
        assert!(
            sender
                .confirm(&a.id, &wrong)
                .unwrap_err()
                .contains("不一致")
        );
        assert_eq!(sender.status().unwrap().phase, "failed");
        assert!(receiver.status().unwrap().offer.is_none());
        receiver.cancel().unwrap();
        wait_cleanup(scratch.path());
        assert!(
            ensure_length(
                PayloadKind::PracticePack,
                PayloadKind::PracticePack.max_bytes() + 1
            )
            .is_err()
        );
        assert!(ensure_length(PayloadKind::Score, PayloadKind::Score.max_bytes() + 1).is_err());
    }

    #[test]
    fn nearby_tamper_and_cancel_do_not_commit_or_leave_staged_files() {
        for cancel in [false, true] {
            let receiver = Arc::new(NearbyTransfer::default());
            let sender = NearbyTransfer::default();
            let scratch = tempfile::tempdir().unwrap();
            let endpoint = receiver
                .start_receive(HOST, MASK, scratch.path().into())
                .unwrap();
            let pin = parse_pin(&endpoint.fingerprint).unwrap();
            let peer = Session::new("sender-test".into(), Role::Sender, Phase::Connecting, 8);
            sender
                .spawn(peer, move |session| {
                    let mut stream = dial_with_alpns(
                        SocketAddrV4::new(HOST, endpoint.port),
                        pin,
                        &[ALPN_V1],
                        session,
                    )?;
                    pair(&mut stream, session)?;
                    write_offer(
                        &mut stream,
                        PayloadKind::PracticePack,
                        "Pack",
                        8,
                        sha256(b"expected"),
                    )
                    .unwrap();
                    assert_eq!(stream.read_control().unwrap(), READY);
                    session.publish(Phase::Sending)?;
                    if cancel {
                        stream.write_all(b"only").unwrap();
                        stream.flush().unwrap();
                        assert!(stream.read_control().is_err());
                    } else {
                        stream.write_all(b"tampered").unwrap();
                        stream.write_all(END).unwrap();
                        stream.flush().unwrap();
                        assert_eq!(stream.read_control().unwrap(), DECLINED);
                    }
                    session.publish(Phase::Sent)
                })
                .unwrap();
            let (a, b) = match_pair(&sender, &receiver);
            sender.confirm(&a.id, &b.code).unwrap();
            receiver.confirm(&b.id, &a.code).unwrap();
            let offer = until(&receiver, "awaitingApproval").offer.unwrap();
            let accepting = {
                let receiver = Arc::clone(&receiver);
                thread::spawn(move || {
                    receiver.accept(&offer.id, |_, _| {
                        panic!("invalid files cannot be committed")
                    })
                })
            };
            if cancel {
                until(&sender, "sending");
                receiver.cancel().unwrap();
            }
            assert!(accepting.join().unwrap().is_err());
            until(&sender, "sent");
            wait_cleanup(scratch.path());
        }
    }

    #[test]
    fn nearby_v2_pairs_once_and_supports_multiple_batches_declines_partial_commits_and_clean_disconnect()
    {
        let receiver = NearbyTransfer::default();
        let sender = NearbyTransfer::default();
        let incoming_dir = tempfile::tempdir().unwrap();
        let outgoing_dir = tempfile::tempdir().unwrap();

        let endpoint = receiver
            .start_receive(HOST, MASK, incoming_dir.path().into())
            .unwrap();
        let sender_session = sender
            .start_pair(SocketAddrV4::new(HOST, endpoint.port), &endpoint.fingerprint)
            .unwrap();

        // Single 8-digit SAS pairing for the whole session.
        let (a, b) = match_pair(&sender, &receiver);
        assert_eq!(a.id, sender_session);
        sender.confirm(&a.id, &b.code).unwrap();
        receiver.confirm(&b.id, &a.code).unwrap();

        let sender_paired = until(&sender, "pairedIdle");
        let receiver_paired = until(&receiver, "pairedIdle");
        assert!(sender_paired.protocol_v2);
        assert!(receiver_paired.protocol_v2);

        // Batch 1: click-to-send 1 song, accepted & committed.
        let song1 = br#"{"Title":"Song One","Lines":[{"Text":"C G Am F"}]}"#.to_vec();
        let dir1 = outgoing_dir.path().to_path_buf();
        let data1 = song1.clone();
        sender
            .queue_batch(
                &sender_session,
                vec![QueuedSendItem {
                    item_id: "item-1".into(),
                    song_id: Some("song-1".into()),
                    kind: PayloadKind::Score,
                    title: "Song One".into(),
                    bytes: data1.len() as u64,
                    prepare: Box::new(move || Ok(outgoing(&dir1, &data1))),
                }],
            )
            .unwrap();
        let batch1 = until(&receiver, "awaitingBatchApproval").batch_offer.unwrap();
        assert_eq!(batch1.items.len(), 1);
        let outcomes1 = receiver
            .decide_batch(&b.id, &batch1.batch_id, vec!["item-1".into()], |offer, file| {
                let mut got = Vec::new();
                file.read_to_end(&mut got).unwrap();
                assert_eq!(offer.title, "Song One");
                assert_eq!(got, song1);
                Ok("imported-1".into())
            })
            .unwrap();
        assert_eq!(outcomes1.len(), 1);
        assert_eq!(outcomes1[0].imported_id.as_deref(), Some("imported-1"));
        assert_eq!(until(&sender, "pairedIdle").items[0].status, "committed");
        assert_eq!(until(&receiver, "pairedIdle").items[0].status, "committed");

        // Batch 2: receiver declines entire batch -> session stays paired!
        let song2 = br#"{"Title":"Song Two","Lines":[]}"#.to_vec();
        let dir2 = outgoing_dir.path().to_path_buf();
        let data2 = song2.clone();
        sender
            .queue_batch(
                &sender_session,
                vec![QueuedSendItem {
                    item_id: "item-2".into(),
                    song_id: Some("song-2".into()),
                    kind: PayloadKind::Score,
                    title: "Song Two".into(),
                    bytes: data2.len() as u64,
                    prepare: Box::new(move || Ok(outgoing(&dir2, &data2))),
                }],
            )
            .unwrap();
        let batch2 = until(&receiver, "awaitingBatchApproval").batch_offer.unwrap();
        let outcomes2 = receiver
            .decide_batch(&b.id, &batch2.batch_id, vec![], |_, _| {
                panic!("declined batch must not commit")
            })
            .unwrap();
        assert!(outcomes2.is_empty());
        let sender_after_decline = until(&sender, "pairedIdle");
        assert_eq!(sender_after_decline.items[1].status, "declined");
        assert_eq!(until(&receiver, "pairedIdle").items[1].status, "declined");

        // Batch 3: 3-song batch where receiver unchecks item-4, item-3 fails commit (e.g. CORE-01),
        // and item-5 succeeds cleanly — session still remains alive!
        let song3 = br#"{"Title":"Song Three","Lines":[]}"#.to_vec();
        let song4 = br#"{"Title":"Song Four","Lines":[]}"#.to_vec();
        let song5 = br#"{"Title":"Song Five","Lines":[]}"#.to_vec();
        let d3 = outgoing_dir.path().to_path_buf();
        let d4 = outgoing_dir.path().to_path_buf();
        let d5 = outgoing_dir.path().to_path_buf();
        let s3 = song3.clone();
        let s4 = song4.clone();
        let s5 = song5.clone();
        sender
            .queue_batch(
                &sender_session,
                vec![
                    QueuedSendItem {
                        item_id: "item-3".into(),
                        song_id: Some("song-3".into()),
                        kind: PayloadKind::Score,
                        title: "Song Three".into(),
                        bytes: s3.len() as u64,
                        prepare: Box::new(move || Ok(outgoing(&d3, &s3))),
                    },
                    QueuedSendItem {
                        item_id: "item-4".into(),
                        song_id: Some("song-4".into()),
                        kind: PayloadKind::Score,
                        title: "Song Four".into(),
                        bytes: s4.len() as u64,
                        prepare: Box::new(move || Ok(outgoing(&d4, &s4))),
                    },
                    QueuedSendItem {
                        item_id: "item-5".into(),
                        song_id: Some("song-5".into()),
                        kind: PayloadKind::Score,
                        title: "Song Five".into(),
                        bytes: s5.len() as u64,
                        prepare: Box::new(move || Ok(outgoing(&d5, &s5))),
                    },
                ],
            )
            .unwrap();
        let batch3 = until(&receiver, "awaitingBatchApproval").batch_offer.unwrap();
        assert_eq!(batch3.items.len(), 3);
        let outcomes3 = receiver
            .decide_batch(
                &b.id,
                &batch3.batch_id,
                vec!["item-3".into(), "item-5".into()],
                |offer, _| {
                    if offer.title == "Song Three" {
                        Err("仅支持单声道或立体声伴奏，未导入。".into())
                    } else {
                        Ok("imported-5".into())
                    }
                },
            )
            .unwrap();
        assert_eq!(outcomes3.len(), 2);
        assert!(outcomes3[0].imported_id.is_none());
        assert!(outcomes3[0].detail.as_deref().unwrap().contains("未导入"));
        assert_eq!(outcomes3[1].imported_id.as_deref(), Some("imported-5"));

        let sender_final = until(&sender, "pairedIdle");
        let status_of = |id: &str| {
            sender_final
                .items
                .iter()
                .find(|item| item.item_id == id)
                .unwrap()
                .status
        };
        assert_eq!(status_of("item-3"), "failed");
        assert_eq!(status_of("item-4"), "declined");
        assert_eq!(status_of("item-5"), "committed");

        // Graceful disconnect propagates cleanly to both ends.
        sender.disconnect(Some(&sender_session)).unwrap();
        assert_eq!(until(&sender, "disconnected").phase, "disconnected");
        assert_eq!(until(&receiver, "disconnected").phase, "disconnected");
        wait_cleanup(incoming_dir.path());
        wait_cleanup(outgoing_dir.path());
    }

    #[test]
    fn nearby_v2_abort_item_keeps_session_alive_for_remaining_items() {
        let receiver = NearbyTransfer::default();
        let sender = NearbyTransfer::default();
        let incoming_dir = tempfile::tempdir().unwrap();
        let outgoing_dir = tempfile::tempdir().unwrap();

        let endpoint = receiver
            .start_receive(HOST, MASK, incoming_dir.path().into())
            .unwrap();
        let sender_session = sender
            .start_pair(SocketAddrV4::new(HOST, endpoint.port), &endpoint.fingerprint)
            .unwrap();
        let (a, b) = match_pair(&sender, &receiver);
        sender.confirm(&a.id, &b.code).unwrap();
        receiver.confirm(&b.id, &a.code).unwrap();
        until(&sender, "pairedIdle");
        until(&receiver, "pairedIdle");

        let song_a = br#"{"Title":"Aborted Song","Lines":[]}"#.to_vec();
        let song_b = br#"{"Title":"Kept Song","Lines":[]}"#.to_vec();
        let d_a = outgoing_dir.path().to_path_buf();
        let d_b = outgoing_dir.path().to_path_buf();
        let bytes_a = song_a.clone();
        let bytes_b = song_b.clone();
        sender
            .queue_batch(
                &sender_session,
                vec![
                    QueuedSendItem {
                        item_id: "abort-me".into(),
                        song_id: Some("sa".into()),
                        kind: PayloadKind::Score,
                        title: "Aborted Song".into(),
                        bytes: bytes_a.len() as u64,
                        prepare: Box::new(move || Ok(outgoing(&d_a, &bytes_a))),
                    },
                    QueuedSendItem {
                        item_id: "keep-me".into(),
                        song_id: Some("sb".into()),
                        kind: PayloadKind::Score,
                        title: "Kept Song".into(),
                        bytes: bytes_b.len() as u64,
                        prepare: Box::new(move || Ok(outgoing(&d_b, &bytes_b))),
                    },
                ],
            )
            .unwrap();

        let offer = until(&receiver, "awaitingBatchApproval").batch_offer.unwrap();
        // Mark first item aborted on sender while receiver is approving the batch.
        sender.abort_item(&sender_session, "abort-me").unwrap();
        let outcomes = receiver
            .decide_batch(
                &b.id,
                &offer.batch_id,
                vec!["abort-me".into(), "keep-me".into()],
                |item, _| Ok(format!("imported-{}", item.title)),
            )
            .unwrap();
        assert_eq!(outcomes.len(), 1);
        assert_eq!(outcomes[0].item_id, "keep-me");
        assert_eq!(outcomes[0].imported_id.as_deref(), Some("imported-Kept Song"));
        let status = until(&sender, "pairedIdle");
        assert_eq!(status.items[0].status, "aborted");
        assert_eq!(status.items[1].status, "committed");
        sender.disconnect(Some(&sender_session)).unwrap();
        until(&receiver, "disconnected");
        wait_cleanup(incoming_dir.path());
        wait_cleanup(outgoing_dir.path());
    }

    #[test]
    fn nearby_v2_sender_falls_back_cleanly_against_v1_only_receiver() {
        let receiver = NearbyTransfer::default();
        let sender = NearbyTransfer::default();
        let incoming_dir = tempfile::tempdir().unwrap();
        let outgoing_dir = tempfile::tempdir().unwrap();

        // Simulate a v2.0.5 receiver that only advertises ALPN_V1.
        let subnet = LocalSubnet::new(HOST, MASK).unwrap();
        let listener = TcpListener::bind(SocketAddrV4::new(HOST, 0)).unwrap();
        listener.set_nonblocking(true).unwrap();
        let port = listener.local_addr().unwrap().port();
        let (config, fp) = crate::lan_share::server_config_with_alpn(ALPN_V1).unwrap();
        let recv_id = device_id(&fp);
        let recv_session = Session::new(recv_id, Role::Receiver, Phase::Listening, 0);
        let scratch = incoming_dir.path().to_path_buf();
        receiver
            .spawn(recv_session, move |session| {
                receive(listener, config, subnet, &scratch, session)
            })
            .unwrap();

        let sender_session = sender
            .start_pair(SocketAddrV4::new(HOST, port), &hex(&fp))
            .unwrap();
        let (a, b) = match_pair(&sender, &receiver);
        sender.confirm(&a.id, &b.code).unwrap();
        receiver.confirm(&b.id, &a.code).unwrap();

        let paired = until(&sender, "pairedIdle");
        assert!(!paired.protocol_v2, "must negotiate v1 fallback against v1-only peer");

        // Multi-item batch rejected cleanly in v1 fallback mode.
        let dir_err = outgoing_dir.path().to_path_buf();
        let dir_err2 = outgoing_dir.path().to_path_buf();
        assert!(
            sender
                .queue_batch(
                    &sender_session,
                    vec![
                        QueuedSendItem {
                            item_id: "x1".into(),
                            song_id: None,
                            kind: PayloadKind::Score,
                            title: "One".into(),
                            bytes: 20,
                            prepare: Box::new(move || Ok(outgoing(&dir_err, b"12345678901234567890"))),
                        },
                        QueuedSendItem {
                            item_id: "x2".into(),
                            song_id: None,
                            kind: PayloadKind::Score,
                            title: "Two".into(),
                            bytes: 20,
                            prepare: Box::new(move || Ok(outgoing(&dir_err2, b"12345678901234567890"))),
                        },
                    ],
                )
                .is_err()
        );

        // Single-item send succeeds over v1 wire format.
        let score_bytes = br#"{"Title":"Compat Song","Lines":[]}"#.to_vec();
        let d1 = outgoing_dir.path().to_path_buf();
        let s1 = score_bytes.clone();
        sender
            .queue_batch(
                &sender_session,
                vec![QueuedSendItem {
                    item_id: "compat-1".into(),
                    song_id: Some("compat".into()),
                    kind: PayloadKind::Score,
                    title: "Compat Song".into(),
                    bytes: s1.len() as u64,
                    prepare: Box::new(move || Ok(outgoing(&d1, &s1))),
                }],
            )
            .unwrap();
        let offer = until(&receiver, "awaitingApproval").offer.unwrap();
        assert_eq!(offer.title, "Compat Song");
        let imported = receiver
            .accept(&offer.id, |_, _| Ok("v1-imported".into()))
            .unwrap();
        assert_eq!(imported, "v1-imported");
        assert_eq!(until(&sender, "sent").items[0].status, "committed");
        wait_cleanup(incoming_dir.path());
        wait_cleanup(outgoing_dir.path());
    }
}
