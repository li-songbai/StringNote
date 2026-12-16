//! Foreground nearby transfers. Discovery is an untrusted route and certificate hint;
//! manual verification authenticates a fresh TLS channel, not a device name.
use crate::lan_share::{
    LocalSubnet, TimedStream, allowed_ip, device_id, pinned_client, score_title,
    server_config_with_alpn, sha256, unix_millis,
};
use ring::{
    digest,
    rand::{SecureRandom, SystemRandom},
};
use rustls::{ClientConnection, ServerConfig, ServerConnection, StreamOwned};
use serde::{Deserialize, Serialize};
use std::{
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

const ALPN: &[u8] = b"stringnote-nearby/1";
const EXPORTER: &[u8] = b"EXPORTER-StringNote-Nearby-SAS-v1";
const LIFETIME: Duration = Duration::from_secs(180);
const HANDSHAKE: Duration = Duration::from_secs(4);
const BUFFER_BYTES: usize = 64 * 1024;
const MAX_TITLE_BYTES: usize = 512;
const HEADER_BYTES: usize = 43;
const CONFIRMED: u8 = b'Y';
const READY: u8 = b'R';
const COMMITTED: u8 = b'K';
const DECLINED: u8 = b'N';
const END: &[u8; 4] = b"SNE!";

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

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NearbyStatus {
    pub id: Option<String>,
    pub phase: &'static str,
    pub role: Option<&'static str>,
    pub pairing: Option<Pairing>,
    pub offer: Option<NearbyOffer>,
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
    AwaitingApproval(NearbyOffer),
    AwaitingRemoteApproval,
    Sending,
    Receiving(NearbyOffer),
    Verified(NearbyOffer, NamedTempFile),
    Committing,
    Sent,
    Received(String),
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
            Self::AwaitingApproval(_) => "awaitingApproval",
            Self::AwaitingRemoteApproval => "awaitingRemoteApproval",
            Self::Sending => "sending",
            Self::Receiving(_) | Self::Verified(..) => "receiving",
            Self::Committing => "committing",
            Self::Sent => "sent",
            Self::Received(_) => "received",
            Self::Cancelled => "cancelled",
            Self::Expired => "expired",
            Self::Failed(_) => "failed",
        }
    }

    fn active(&self) -> bool {
        !matches!(
            self,
            Self::Sent | Self::Received(_) | Self::Cancelled | Self::Expired | Self::Failed(_)
        )
    }

    fn error(&self) -> String {
        match self {
            Self::Cancelled => "附近互传已取消。".into(),
            Self::Expired => "附近互传已超时，请重新配对。".into(),
            Self::Failed(error) => error.clone(),
            _ => "没有等待此操作的附近互传会话。".into(),
        }
    }
}

struct Progress {
    phase: Phase,
    socket: Option<TcpStream>,
    deadline: Instant,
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
        self.set(progress, phase);
        if let Some(socket) = progress.socket.take() {
            let _ = socket.shutdown(Shutdown::Both);
        }
    }

    fn expire(&self, progress: &mut Progress) {
        if Instant::now() >= progress.deadline
            && progress.phase.active()
            && !matches!(progress.phase, Phase::Committing)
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
                    if let Err(error) = result
                        && progress.phase.active()
                        && !matches!(progress.phase, Phase::Committing)
                    {
                        work.set(&mut progress, Phase::Failed(error));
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
        let (config, fingerprint) = server_config_with_alpn(ALPN)?;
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
            send(endpoint, pin, kind, title, file, session)
        })
    }

    pub fn status(&self) -> Result<NearbyStatus, String> {
        let Some(session) = self.session()? else {
            return Ok(NearbyStatus {
                id: None,
                phase: "idle",
                role: None,
                pairing: None,
                offer: None,
                imported_id: None,
                detail: None,
                bytes_transferred: 0,
                total_bytes: 0,
            });
        };
        let mut progress = session.lock()?;
        session.expire(&mut progress);
        let phase = &progress.phase;
        Ok(NearbyStatus {
            id: Some(session.id.clone()),
            phase: phase.name(),
            role: Some(if session.role == Role::Sender {
                "sender"
            } else {
                "receiver"
            }),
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
            bytes_transferred: session.bytes.load(Ordering::Relaxed),
            total_bytes: session.total.load(Ordering::Relaxed),
        })
    }

    pub fn suspend_idle_receive(&self) -> Result<(), String> {
        let slot = self.0.lock().map_err(|_| "附近互传会话不可用。")?;
        if let Some(session) = slot.as_ref() {
            let mut progress = session.lock()?;
            session.expire(&mut progress);
            if matches!(progress.phase, Phase::Listening) {
                session.stop(&mut progress, Phase::Cancelled);
            } else if progress.phase.active() {
                return Err("已有附近互传进行中。请先完成或取消。".into());
            }
        }
        Ok(())
    }

    pub fn cancel(&self) -> Result<(), String> {
        if let Some(session) = self.session()? {
            let mut progress = session.lock()?;
            if matches!(progress.phase, Phase::Committing) {
                return Err("曲谱正在入库，暂不能取消。".into());
            }
            if progress.phase.active() {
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

    /// Validate application format and title, then commit synchronously inside the callback.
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

enum EncryptedStream {
    In(StreamOwned<ServerConnection, TimedStream>),
    Out(StreamOwned<ClientConnection, TimedStream>),
}

impl EncryptedStream {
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
    if tls.alpn_protocol() != Some(ALPN) {
        return Err("对方未使用弦笺附近配对协议。".into());
    }
    let mut stream = EncryptedStream::In(StreamOwned::new(tls, timed));
    let code = pairing_code(&mut stream, session.role)?;
    stream.set_deadline(session.finish_probe(code)?);
    Ok(stream)
}

fn dial(
    endpoint: SocketAddrV4,
    pin: [u8; 32],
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
    let mut tls = pinned_client(pin, ALPN)?;
    while tls.is_handshaking() {
        tls.complete_io(&mut timed)
            .map_err(|_| "附近设备身份不匹配或加密连接中断，请重新发现。")?;
    }
    if tls.alpn_protocol() != Some(ALPN) {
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

fn send(
    endpoint: SocketAddrV4,
    pin: [u8; 32],
    kind: PayloadKind,
    title: String,
    mut file: NamedTempFile,
    session: &Session,
) -> Result<(), String> {
    let mut stream = dial(endpoint, pin, session)?;
    pair(&mut stream, session)?;
    let bytes = session.total.load(Ordering::Relaxed);
    let source = file.as_file_mut();
    source.rewind().map_err(|_| "无法读取待发送曲谱。")?;
    let hash =
        copy_and_hash(source, &mut io::sink(), bytes, None).map_err(|_| "无法校验待发送曲谱。")?;
    source.rewind().map_err(|_| "无法读取待发送曲谱。")?;
    session.publish(Phase::AwaitingRemoteApproval)?;
    write_offer(&mut stream, kind, &title, bytes, hash).map_err(|_| "未能向对方送达曲谱信息。")?;
    if stream.read_control().ok() != Some(READY) {
        return Err("接收方未同意接收，未传送曲谱。".into());
    }
    session.publish(Phase::Sending)?;
    copy_and_hash(source, &mut stream, bytes, Some(&session.bytes))
        .map_err(|_| "附近传输未完成，未收到对方入库确认。")?;
    let reply = stream
        .write_all(END)
        .and_then(|_| stream.flush())
        .and_then(|_| stream.read_control());
    match reply {
        Ok(COMMITTED) => session.publish(Phase::Sent),
        Ok(DECLINED) => Err("对方未能导入文件。".into()),
        _ => Err("未收到对方的入库确认。曲谱可能已导入，请让对方先检查曲库再重发。".into()),
    }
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
    let (offer, hash) = read_offer(&mut stream, &session.id)?;
    session.total.store(offer.bytes, Ordering::Relaxed);
    session.publish(Phase::AwaitingApproval(offer.clone()))?;
    let mut progress = session.lock()?;
    while matches!(progress.phase, Phase::AwaitingApproval(_)) {
        progress = session.wait(progress)?;
    }
    if !matches!(progress.phase, Phase::Receiving(_)) {
        return Err(progress.phase.error());
    }
    drop(progress);

    let mut staged =
        NamedTempFile::new_in(scratch).map_err(|_| "无法准备接收文件，请检查应用存储空间。")?;
    stream
        .control(READY)
        .map_err(|_| "对方已断开，未接收文件。")?;
    let result = (|| -> Result<(), String> {
        let actual = copy_and_hash(
            &mut stream,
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
                    let mut stream = dial(SocketAddrV4::new(HOST, endpoint.port), pin, session)?;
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
}
