//! One opted-in IPv4 LAN receive session. Discovery is never an authentication source.
use base64::{Engine as _, engine::general_purpose::URL_SAFE_NO_PAD};
use ring::{digest, rand::{SecureRandom, SystemRandom}};
use rustls::{
    ClientConfig, ClientConnection, DigitallySignedStruct, ServerConfig, ServerConnection,
    SignatureScheme, StreamOwned,
    client::danger::{HandshakeSignatureValid, ServerCertVerified, ServerCertVerifier},
    crypto::{CryptoProvider, WebPkiSupportedAlgorithms, verify_tls12_signature, verify_tls13_signature},
    pki_types::{CertificateDer, PrivatePkcs8KeyDer, ServerName, UnixTime},
};
use serde::Serialize;
use std::{
    io::{self, Read, Write},
    net::{IpAddr, Ipv4Addr, Shutdown, SocketAddr, SocketAddrV4, TcpListener, TcpStream},
    sync::{Arc, Condvar, Mutex, MutexGuard},
    thread,
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};
use subtle::ConstantTimeEq;

const PREFIX: &str = "SNLAN1:";
const ALPN: &[u8] = b"stringnote-lan/1";
const TLS_NAME: &str = "stringnote-lan.local";
const MAX_SCORE_BYTES: usize = 2 * 1024 * 1024;
const MAX_TITLE_BYTES: usize = 512;
const INVITE_BYTES: usize = 78;
const OFFER_HEADER_BYTES: usize = 70;
const LIFETIME: Duration = Duration::from_secs(120);
const HANDSHAKE: Duration = Duration::from_secs(4);
const APPROVED: &[u8; 1] = b"Y";
const COMMITTED: &[u8; 1] = b"K";
const DECLINED: &[u8; 1] = b"N";

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LanInvitation {
    pub code: String,
    pub expires_at: u64,
    pub device_id: String,
    pub port: u16,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LanOffer {
    pub id: String,
    pub title: String,
    pub bytes: usize,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LanStatus {
    pub phase: &'static str,
    pub offer: Option<LanOffer>,
    pub imported_id: Option<String>,
    pub detail: Option<String>,
}

#[derive(Default)]
pub struct LanShare(Mutex<Option<Arc<Session>>>);

struct Session {
    id: String,
    expires: Instant,
    progress: Mutex<Progress>,
    changed: Condvar,
}

struct Progress {
    phase: Phase,
    socket: Option<TcpStream>,
}

enum Phase {
    Listening,
    AwaitingApproval(LanOffer),
    Receiving,
    Ready(Vec<u8>),
    Committing,
    Received(String),
    Cancelled,
    Expired,
    Failed(String),
}

impl Phase {
    fn is_active(&self) -> bool {
        matches!(self, Self::Listening | Self::AwaitingApproval(_) | Self::Receiving | Self::Ready(_) | Self::Committing)
    }

    fn status(&self) -> LanStatus {
        let phase = match self {
            Self::Listening => "listening",
            Self::AwaitingApproval(_) => "awaitingApproval",
            Self::Receiving | Self::Ready(_) => "receiving",
            Self::Committing => "committing",
            Self::Received(_) => "received",
            Self::Cancelled => "cancelled",
            Self::Expired => "expired",
            Self::Failed(_) => "failed",
        };
        LanStatus {
            phase,
            offer: if let Self::AwaitingApproval(offer) = self { Some(offer.clone()) } else { None },
            imported_id: if let Self::Received(id) = self { Some(id.clone()) } else { None },
            detail: if let Self::Failed(error) = self { Some(error.clone()) } else { None },
        }
    }

    fn error(&self) -> String {
        match self {
            Self::Cancelled => "局域网接收已取消。".into(),
            Self::Expired => "连接码已过期，请重新开启接收。".into(),
            Self::Failed(error) => error.clone(),
            _ => "当前没有待确认的局域网曲谱。".into(),
        }
    }
}

impl Session {
    fn lock(&self) -> Result<MutexGuard<'_, Progress>, String> {
        self.progress.lock().map_err(|_| "局域网接收会话不可用。".into())
    }

    fn signal(&self, progress: &mut Progress, phase: Phase) {
        progress.phase = phase;
        self.changed.notify_all();
    }

    fn terminate(&self, progress: &mut Progress, phase: Phase) {
        self.signal(progress, phase);
        if let Some(socket) = progress.socket.take() {
            let _ = socket.shutdown(Shutdown::Both);
        }
    }

    fn expire(&self, progress: &mut Progress) {
        if Instant::now() >= self.expires && progress.phase.is_active()
            && !matches!(progress.phase, Phase::Committing)
        {
            self.terminate(progress, Phase::Expired);
        }
    }

    fn wait_until<'a>(&self, guard: MutexGuard<'a, Progress>) -> Result<MutexGuard<'a, Progress>, String> {
        let delay = self.expires.saturating_duration_since(Instant::now());
        let (mut guard, _) = self.changed.wait_timeout(guard, delay)
            .map_err(|_| "局域网接收会话不可用。".to_string())?;
        self.expire(&mut guard);
        Ok(guard)
    }
}

impl LanShare {
    pub fn begin_receive(&self, bind_ip: Ipv4Addr, netmask: Ipv4Addr) -> Result<LanInvitation, String> {
        self.begin_with_lifetime(bind_ip, netmask, LIFETIME)
    }

    fn begin_with_lifetime(&self, bind_ip: Ipv4Addr, netmask: Ipv4Addr, lifetime: Duration) -> Result<LanInvitation, String> {
        let subnet = LocalSubnet::new(bind_ip, netmask)?;
        let mut slot = self.0.lock().map_err(|_| "局域网接收会话不可用。")?;
        if let Some(previous) = slot.as_ref() {
            let mut progress = previous.lock()?;
            previous.expire(&mut progress);
            if progress.phase.is_active() {
                return Err("已有局域网接收会话，请先结束该会话。".into());
            }
        }
        let listener = TcpListener::bind(SocketAddrV4::new(bind_ip, 0))
            .map_err(|error| format!("无法在选定网卡开启接收，请检查局域网和系统权限：{error}"))?;
        listener.set_nonblocking(true).map_err(|error| error.to_string())?;
        let port = listener.local_addr().map_err(|error| error.to_string())?.port();

        let (config, fingerprint) = server_config()?;
        let mut token = [0; 32];
        SystemRandom::new().fill(&mut token).map_err(|_| "无法生成临时安全令牌。")?;
        let now = unix_millis()?;
        let expires_at = now + lifetime.as_millis() as u64;
        let id = device_id(&fingerprint);
        let code = Invite { endpoint: SocketAddrV4::new(bind_ip, port), expires_at, fingerprint, token }.encode();
        let session = Arc::new(Session {
            id: id.clone(),
            expires: Instant::now() + lifetime,
            progress: Mutex::new(Progress { phase: Phase::Listening, socket: None }),
            changed: Condvar::new(),
        });
        let worker_session = Arc::clone(&session);
        thread::Builder::new().name("stringnote-lan-receive".into()).spawn(move || {
            let result = receive(listener, config, token, subnet, &worker_session);
            if let Err(error) = result
                && let Ok(mut progress) = worker_session.lock()
                && progress.phase.is_active()
                && !matches!(progress.phase, Phase::Committing)
            {
                worker_session.terminate(&mut progress, Phase::Failed(error));
            }
        }).map_err(|error| format!("无法开启局域网接收：{error}"))?;
        *slot = Some(session);
        Ok(LanInvitation { code, expires_at, device_id: id, port })
    }

    fn session(&self) -> Result<Option<Arc<Session>>, String> {
        Ok(self.0.lock().map_err(|_| "局域网接收会话不可用。")?.clone())
    }

    pub fn status(&self) -> Result<LanStatus, String> {
        let Some(session) = self.session()? else {
            return Ok(LanStatus { phase: "idle", offer: None, imported_id: None, detail: None });
        };
        let mut progress = session.lock()?;
        session.expire(&mut progress);
        Ok(progress.phase.status())
    }

    pub fn cancel_receive(&self) -> Result<(), String> {
        if let Some(session) = self.session()? {
            let mut progress = session.lock()?;
            if matches!(progress.phase, Phase::Committing) {
                return Err("曲谱正在完成入库，暂不能取消。".into());
            }
            if progress.phase.is_active() {
                session.terminate(&mut progress, Phase::Cancelled);
            }
        }
        Ok(())
    }

    pub fn reject(&self, offer_id: &str) -> Result<(), String> {
        let session = self.session()?.ok_or("当前没有待确认的局域网曲谱。")?;
        let mut progress = session.lock()?;
        session.expire(&mut progress);
        if !matches!(&progress.phase, Phase::AwaitingApproval(offer) if offer.id == offer_id) {
            return Err(progress.phase.error());
        }
        session.terminate(&mut progress, Phase::Cancelled);
        Ok(())
    }

    /// The caller must commit to the library synchronously and must not activate playback.
    pub fn accept(&self, offer_id: &str, commit: impl FnOnce(Vec<u8>) -> Result<String, String>) -> Result<String, String> {
        let session = self.session()?.ok_or("当前没有待确认的局域网曲谱。")?;
        let mut progress = session.lock()?;
        session.expire(&mut progress);
        if !matches!(&progress.phase, Phase::AwaitingApproval(offer) if offer.id == offer_id) {
            return Err(progress.phase.error());
        }
        session.signal(&mut progress, Phase::Receiving);
        while matches!(progress.phase, Phase::Receiving) {
            progress = session.wait_until(progress)?;
        }
        let Phase::Ready(_) = &progress.phase else { return Err(progress.phase.error()); };
        let Phase::Ready(payload) = std::mem::replace(&mut progress.phase, Phase::Committing) else {
            return Err("没有收到曲谱数据。".into());
        };
        drop(progress);
        let result = commit(payload);
        let mut progress = session.lock()?;
        let phase = match &result {
            Ok(id) => Phase::Received(id.clone()),
            Err(error) => Phase::Failed(error.clone()),
        };
        session.signal(&mut progress, phase);
        result
    }
}

impl Drop for LanShare {
    fn drop(&mut self) { let _ = self.cancel_receive(); }
}

struct Invite {
    endpoint: SocketAddrV4,
    expires_at: u64,
    fingerprint: [u8; 32],
    token: [u8; 32],
}

impl Invite {
    fn encode(&self) -> String {
        let mut data = [0; INVITE_BYTES];
        data[..4].copy_from_slice(&self.endpoint.ip().octets());
        data[4..6].copy_from_slice(&self.endpoint.port().to_be_bytes());
        data[6..14].copy_from_slice(&self.expires_at.to_be_bytes());
        data[14..46].copy_from_slice(&self.fingerprint);
        data[46..].copy_from_slice(&self.token);
        format!("{PREFIX}{}", URL_SAFE_NO_PAD.encode(data))
    }

    fn parse(code: &str) -> Result<Self, String> {
        let error = || "无效的弦笺局域网连接码，请重新扫码或复制整条连接码。".to_string();
        let encoded = code.trim().strip_prefix(PREFIX).ok_or_else(error)?;
        if encoded.len() != 104 { return Err(error()); }
        let data: [u8; INVITE_BYTES] = URL_SAFE_NO_PAD.decode(encoded).map_err(|_| error())?
            .try_into().map_err(|_| error())?;
        let ip = Ipv4Addr::new(data[0], data[1], data[2], data[3]);
        let port = u16::from_be_bytes([data[4], data[5]]);
        if !allowed_ip(ip) || port < 1024 { return Err(error()); }
        let expires_at = u64::from_be_bytes(data[6..14].try_into().map_err(|_| error())?);
        let now = unix_millis()?;
        if expires_at <= now { return Err("连接码已过期，请让接收方重新出示。".into()); }
        if expires_at - now > 180_000 { return Err(error()); }
        Ok(Self {
            endpoint: SocketAddrV4::new(ip, port),
            expires_at,
            fingerprint: data[14..46].try_into().map_err(|_| error())?,
            token: data[46..].try_into().map_err(|_| error())?,
        })
    }
}

pub fn invitation_endpoint(code: &str) -> Result<SocketAddrV4, String> {
    Ok(Invite::parse(code)?.endpoint)
}

pub fn invitation_device_id(code: &str) -> Result<String, String> {
    Ok(device_id(&Invite::parse(code)?.fingerprint))
}

pub(super) fn device_id(fingerprint: &[u8; 32]) -> String {
    fingerprint[..8].iter().map(|byte| format!("{byte:02x}")).collect()
}

pub(super) fn unix_millis() -> Result<u64, String> {
    let elapsed = SystemTime::now().duration_since(UNIX_EPOCH)
        .map_err(|_| "设备时钟无效，请核对系统时间。")?;
    u64::try_from(elapsed.as_millis()).map_err(|_| "设备时钟无效，请核对系统时间。".into())
}

pub(super) fn allowed_ip(ip: Ipv4Addr) -> bool {
    let [a, b, c, _] = ip.octets();
    (ip.is_private() || (a == 169 && b == 254 && (1..=254).contains(&c)))
        || (cfg!(test) && ip.is_loopback())
}

#[derive(Clone, Copy)]
pub(super) struct LocalSubnet {
    mask: u32,
    network: u32,
}

impl LocalSubnet {
    pub(super) fn new(ip: Ipv4Addr, netmask: Ipv4Addr) -> Result<Self, String> {
        let mask = u32::from(netmask);
        let host_bits = !mask;
        if mask == 0 || host_bits == 0 || !host_bits.wrapping_add(1).is_power_of_two() {
            return Err("选定网卡没有可用的局域网 IPv4 子网。".into());
        }
        let subnet = Self { mask, network: u32::from(ip) & mask };
        if !subnet.permits(ip) { return Err("请选择本机的局域网 IPv4 地址。".into()); }
        Ok(subnet)
    }

    pub(super) fn permits(&self, ip: Ipv4Addr) -> bool {
        if !allowed_ip(ip) { return false; }
        let value = u32::from(ip);
        let host_bits = !self.mask;
        let host = value & host_bits;
        (value & self.mask) == self.network && (host_bits == 1 || (host != 0 && host != host_bits))
    }
}

pub(super) fn sha256(bytes: &[u8]) -> [u8; 32] {
    let value = digest::digest(&digest::SHA256, bytes);
    let mut hash = [0; 32];
    hash.copy_from_slice(value.as_ref());
    hash
}

// rustls 0.23.48 marked ring deprecated because it lacks post-quantum key exchange.
// Use ordinary TLS 1.3 for these short-lived transfers on all supported targets;
// keep the exception local rather than suppressing general TLS warnings.
#[allow(deprecated)]
fn tls_provider() -> CryptoProvider {
    rustls::crypto::ring::default_provider()
}

fn server_config() -> Result<(Arc<ServerConfig>, [u8; 32]), String> {
    server_config_with_alpn(ALPN)
}

pub(super) fn server_config_with_alpn(alpn: &[u8]) -> Result<(Arc<ServerConfig>, [u8; 32]), String> {
    server_config_with_alpns(&[alpn])
}

pub(super) fn server_config_with_alpns(alpns: &[&[u8]]) -> Result<(Arc<ServerConfig>, [u8; 32]), String> {
    let identity = rcgen::generate_simple_self_signed(vec![TLS_NAME.to_owned()])
        .map_err(|error| format!("无法建立临时加密身份：{error}"))?;
    let certificate = identity.cert.der().clone();
    let fingerprint = sha256(certificate.as_ref());
    let key = PrivatePkcs8KeyDer::from(identity.signing_key.serialize_der());
    let mut server = ServerConfig::builder_with_provider(Arc::new(tls_provider()))
        .with_protocol_versions(&[&rustls::version::TLS13]).map_err(|error| error.to_string())?
        .with_no_client_auth()
        .with_single_cert(vec![certificate], key.into()).map_err(|error| error.to_string())?;
    server.alpn_protocols = alpns.iter().map(|alpn| alpn.to_vec()).collect();
    server.send_tls13_tickets = 0;
    Ok((Arc::new(server), fingerprint))
}

#[derive(Debug)]
struct PinCertificate {
    fingerprint: [u8; 32],
    algorithms: WebPkiSupportedAlgorithms,
}

impl ServerCertVerifier for PinCertificate {
    fn verify_server_cert(
        &self, end_entity: &CertificateDer<'_>, intermediates: &[CertificateDer<'_>],
        _: &ServerName<'_>, _: &[u8], _: UnixTime,
    ) -> Result<ServerCertVerified, rustls::Error> {
        if intermediates.is_empty() && sha256(end_entity.as_ref()) == self.fingerprint {
            Ok(ServerCertVerified::assertion())
        } else {
            Err(rustls::Error::InvalidCertificate(rustls::CertificateError::ApplicationVerificationFailure))
        }
    }

    fn verify_tls12_signature(&self, msg: &[u8], certificate: &CertificateDer<'_>, sig: &DigitallySignedStruct)
        -> Result<HandshakeSignatureValid, rustls::Error> {
        verify_tls12_signature(msg, certificate, sig, &self.algorithms)
    }

    fn verify_tls13_signature(&self, msg: &[u8], certificate: &CertificateDer<'_>, sig: &DigitallySignedStruct)
        -> Result<HandshakeSignatureValid, rustls::Error> {
        verify_tls13_signature(msg, certificate, sig, &self.algorithms)
    }

    fn supported_verify_schemes(&self) -> Vec<SignatureScheme> { self.algorithms.supported_schemes() }
}

pub(super) struct TimedStream {
    pub(super) stream: TcpStream,
    pub(super) deadline: Instant,
}

impl TimedStream {
    fn timeout(&self) -> io::Result<Duration> {
        let remaining = self.deadline.saturating_duration_since(Instant::now());
        if remaining.is_zero() { Err(io::Error::new(io::ErrorKind::TimedOut, "LAN transfer expired")) }
        else { Ok(remaining.max(Duration::from_millis(1))) }
    }
}

impl Read for TimedStream {
    fn read(&mut self, buffer: &mut [u8]) -> io::Result<usize> {
        self.stream.set_read_timeout(Some(self.timeout()?))?;
        self.stream.read(buffer)
    }
}

impl Write for TimedStream {
    fn write(&mut self, buffer: &[u8]) -> io::Result<usize> {
        self.stream.set_write_timeout(Some(self.timeout()?))?;
        self.stream.write(buffer)
    }
    fn flush(&mut self) -> io::Result<()> { self.stream.flush() }
}

fn connect(invite: &Invite) -> Result<StreamOwned<ClientConnection, TimedStream>, String> {
    let remain = Duration::from_millis(invite.expires_at.saturating_sub(unix_millis()?).min(LIFETIME.as_millis() as u64));
    if remain.is_zero() { return Err("连接码已过期，请让接收方重新出示。".into()); }
    let deadline = Instant::now() + remain;
    let address = SocketAddr::V4(invite.endpoint);
    let stream = TcpStream::connect_timeout(&address, remain.min(HANDSHAKE))
        .map_err(|_| "连不上接收方。请确认设备可互访、本地网络权限已开启，且接收页仍打开。".to_string())?;
    let mut connection = pinned_client(invite.fingerprint, ALPN)?;
    let mut timed = TimedStream { stream, deadline: deadline.min(Instant::now() + HANDSHAKE) };
    while connection.is_handshaking() {
        connection.complete_io(&mut timed).map_err(|_| "接收端身份校验或加密连接失败，请核对连接码后重试。")?;
    }
    if connection.alpn_protocol() != Some(ALPN) { return Err("对方未使用弦笺局域网传输协议。".into()); }
    timed.deadline = deadline;
    Ok(StreamOwned::new(connection, timed))
}

pub(super) fn pinned_client(fingerprint: [u8; 32], alpn: &[u8]) -> Result<ClientConnection, String> {
    pinned_client_with_alpns(fingerprint, &[alpn])
}

pub(super) fn pinned_client_with_alpns(
    fingerprint: [u8; 32],
    alpns: &[&[u8]],
) -> Result<ClientConnection, String> {
    let provider = tls_provider();
    let pin = PinCertificate { fingerprint, algorithms: provider.signature_verification_algorithms };
    let mut config = ClientConfig::builder_with_provider(Arc::new(provider))
        .with_protocol_versions(&[&rustls::version::TLS13]).map_err(|error| error.to_string())?
        .dangerous().with_custom_certificate_verifier(Arc::new(pin)).with_no_client_auth();
    config.alpn_protocols = alpns.iter().map(|alpn| alpn.to_vec()).collect();
    config.resumption = rustls::client::Resumption::disabled();
    let name = ServerName::try_from(TLS_NAME).map_err(|_| "局域网协议身份无效。")?;
    ClientConnection::new(Arc::new(config), name).map_err(|error| error.to_string())
}

pub(crate) fn score_title(title: &str) -> String {
    let mut title = title.chars().filter(|character| !character.is_control()).collect::<String>();
    if title.len() > MAX_TITLE_BYTES {
        let mut end = MAX_TITLE_BYTES;
        while !title.is_char_boundary(end) { end -= 1; }
        title.truncate(end);
    }
    let title = title.trim();
    if title.is_empty() { "未命名曲谱".into() } else { title.into() }
}

fn announce(stream: &mut impl Write, token: &[u8; 32], title: &str, payload: &[u8]) -> io::Result<()> {
    let mut header = [0; OFFER_HEADER_BYTES];
    header[..32].copy_from_slice(token);
    header[32..34].copy_from_slice(&(title.len() as u16).to_be_bytes());
    header[34..38].copy_from_slice(&(payload.len() as u32).to_be_bytes());
    header[38..].copy_from_slice(&sha256(payload));
    stream.write_all(&header)?;
    stream.write_all(title.as_bytes())?;
    stream.flush()
}

pub fn send(code: &str, _title: &str, score_bytes: &[u8]) -> Result<(), String> {
    if !(1..=MAX_SCORE_BYTES).contains(&score_bytes.len()) {
        return Err("局域网互传仅支持 2 MiB 以内的单首曲谱，不含伴奏。".into());
    }
    let score = stringnote_score::decode_score_file(score_bytes).map_err(|error| error.to_string())?;
    let title = score_title(&score.title);
    let invite = Invite::parse(code)?;
    let mut stream = connect(&invite)?;
    announce(&mut stream, &invite.token, &title, score_bytes)
        .map_err(|_| "未能发起传输，请确认接收页仍打开。")?;
    let mut answer = [0];
    if stream.read_exact(&mut answer).is_err() || &answer != APPROVED {
        return Err("接收方未同意，或连接已取消、过期。".into());
    }
    let acknowledged = stream.write_all(score_bytes).and_then(|_| stream.flush())
        .and_then(|_| stream.read_exact(&mut answer));
    match acknowledged {
        Ok(()) if &answer == COMMITTED => Ok(()),
        Ok(()) if &answer == DECLINED => Err("接收方未能导入这首曲谱。".into()),
        _ => Err("未收到对方的入库确认，曲谱可能已导入。请先让对方检查曲库，再决定是否重发。".into()),
    }
}

struct AuthenticatedOffer {
    title: String,
    bytes: usize,
    digest: [u8; 32],
}

fn authenticate(stream: &mut StreamOwned<ServerConnection, TimedStream>, token: &[u8; 32]) -> io::Result<AuthenticatedOffer> {
    let invalid = || io::Error::new(io::ErrorKind::InvalidData, "invalid LAN offer");
    let mut header = [0; OFFER_HEADER_BYTES];
    stream.read_exact(&mut header)?;
    if stream.conn.alpn_protocol() != Some(ALPN) || !bool::from(header[..32].ct_eq(token)) {
        return Err(invalid());
    }
    let title_len = u16::from_be_bytes([header[32], header[33]]) as usize;
    let bytes = u32::from_be_bytes([header[34], header[35], header[36], header[37]]) as usize;
    if !(1..=MAX_TITLE_BYTES).contains(&title_len) || !(1..=MAX_SCORE_BYTES).contains(&bytes) {
        return Err(invalid());
    }
    let mut title = vec![0; title_len];
    stream.read_exact(&mut title)?;
    let title = String::from_utf8(title).map_err(|_| invalid())?;
    if title != score_title(&title) { return Err(invalid()); }
    let digest = header[38..].try_into().map_err(|_| invalid())?;
    Ok(AuthenticatedOffer { title, bytes, digest })
}

fn receive(listener: TcpListener, config: Arc<ServerConfig>, token: [u8; 32], subnet: LocalSubnet, session: &Session) -> Result<(), String> {
    let (mut stream, offer) = loop {
        {
            let mut progress = session.lock()?;
            session.expire(&mut progress);
            if !matches!(progress.phase, Phase::Listening) { return Ok(()); }
        }
        let (socket, peer) = match listener.accept() {
            Ok(connection) => connection,
            Err(error) if error.kind() == io::ErrorKind::WouldBlock => {
                thread::sleep(Duration::from_millis(25));
                continue;
            }
            Err(_) => return Err("局域网监听中断，请重新开启接收。".into()),
        };
        if !matches!(peer.ip(), IpAddr::V4(ip) if subnet.permits(ip)) { continue; }
        if socket.set_nonblocking(false).is_err() { continue; }
        let Ok(cloned) = socket.try_clone() else { continue; };
        {
            let mut progress = session.lock()?;
            session.expire(&mut progress);
            if !matches!(progress.phase, Phase::Listening) { return Ok(()); }
            progress.socket = Some(cloned);
        }
        let Ok(connection) = ServerConnection::new(Arc::clone(&config)) else {
            session.lock()?.socket = None;
            continue;
        };
        let timed = TimedStream { stream: socket, deadline: session.expires.min(Instant::now() + HANDSHAKE) };
        let mut stream = StreamOwned::new(connection, timed);
        if let Ok(offer) = authenticate(&mut stream, &token) {
            break (stream, offer);
        }
        session.lock()?.socket = None;
    };
    // One valid offer consumes this invitation; no other connection can enter.
    drop(listener);
    stream.sock.deadline = session.expires;
    let mut progress = session.lock()?;
    session.expire(&mut progress);
    if !matches!(progress.phase, Phase::Listening) { return Ok(()); }
    session.signal(&mut progress, Phase::AwaitingApproval(LanOffer {
        id: session.id.clone(), title: offer.title.clone(), bytes: offer.bytes,
    }));
    while matches!(progress.phase, Phase::AwaitingApproval(_)) {
        progress = session.wait_until(progress)?;
    }
    if !matches!(progress.phase, Phase::Receiving) { return Ok(()); }
    drop(progress);

    // Do not ask the sender for the contents until the user has accepted the offer.
    stream.write_all(APPROVED).and_then(|_| stream.flush())
        .map_err(|_| "对方已断开，未收到曲谱。")?;
    let mut payload = vec![0; offer.bytes];
    stream.read_exact(&mut payload).map_err(|_| "曲谱没有传完，未导入。")?;
    let valid = sha256(&payload) == offer.digest && stringnote_score::decode_score_file(&payload)
        .is_ok_and(|score| score_title(&score.title) == offer.title);
    if !valid {
        let _ = stream.write_all(DECLINED).and_then(|_| stream.flush());
        return Err("收到的曲谱与已确认的信息不一致，未导入。".into());
    }
    let mut progress = session.lock()?;
    session.expire(&mut progress);
    if !matches!(progress.phase, Phase::Receiving) { return Ok(()); }
    session.signal(&mut progress, Phase::Ready(payload));
    while matches!(progress.phase, Phase::Ready(_)) {
        progress = session.wait_until(progress)?;
    }
    while matches!(progress.phase, Phase::Committing) {
        // Never acknowledge ahead of the import result. Still release the
        // socket by the session deadline if local storage is unusually slow.
        if Instant::now() >= session.expires {
            progress.socket = None;
            return Ok(());
        }
        progress = session.wait_until(progress)?;
    }
    let result = match progress.phase {
        Phase::Received(_) => COMMITTED,
        Phase::Failed(_) => DECLINED,
        _ => return Ok(()),
    };
    progress.socket = None;
    drop(progress);
    let _ = stream.write_all(result).and_then(|_| stream.flush());
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    const SCORE: &[u8] = br#"{"Title":"Loopback fixture","Lines":[{"Text":"Test"}]}"#;
    const HOST: Ipv4Addr = Ipv4Addr::LOCALHOST;
    const MASK: Ipv4Addr = Ipv4Addr::new(255, 0, 0, 0);

    fn wait_for_offer(receiver: &LanShare) -> LanOffer {
        let end = Instant::now() + Duration::from_secs(6);
        loop {
            let status = receiver.status().unwrap();
            if let Some(offer) = status.offer { return offer; }
            assert!(matches!(status.phase, "listening" | "awaitingApproval"), "{status:?}");
            assert!(Instant::now() < end, "no offer received before timeout");
            thread::sleep(Duration::from_millis(10));
        }
    }

    #[test]
    fn lan_round_trip_requires_explicit_matching_approval_and_durable_ack() {
        let receiver = LanShare::default();
        let invite = receiver.begin_receive(HOST, MASK).unwrap();
        assert_eq!(invitation_endpoint(&invite.code).unwrap().port(), invite.port);
        assert_eq!(invitation_device_id(&invite.code).unwrap(), invite.device_id);
        assert_eq!(invite.device_id.len(), 16);
        assert!(invite.device_id.bytes().all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte)));
        let sending = thread::spawn(move || send(&invite.code, "Spoofed title", SCORE));
        let offer = wait_for_offer(&receiver);
        assert_eq!(offer.title, "Loopback fixture");
        assert_eq!(offer.bytes, SCORE.len());
        assert!(!sending.is_finished());
        assert!(receiver.accept("stale offer", |_| panic!("wrong session must not import")).is_err());
        assert_eq!(receiver.accept(&offer.id, |bytes| {
            assert_eq!(bytes, SCORE);
            assert!(!sending.is_finished(), "must not acknowledge before import completes");
            Ok("local-test-id".into())
        }).unwrap(), "local-test-id");
        assert!(sending.join().unwrap().is_ok());
        assert_eq!(receiver.status().unwrap().imported_id.as_deref(), Some("local-test-id"));
    }

    #[test]
    fn lan_rejects_non_lan_or_out_of_subnet_addresses_and_expired_codes() {
        let subnet = LocalSubnet::new(Ipv4Addr::new(192, 168, 32, 2), Ipv4Addr::new(255, 255, 255, 0)).unwrap();
        assert!(subnet.permits(Ipv4Addr::new(192, 168, 32, 3)));
        for peer in [Ipv4Addr::new(192, 168, 33, 3), Ipv4Addr::new(192, 168, 32, 255), Ipv4Addr::new(8, 8, 8, 8)] {
            assert!(!subnet.permits(peer));
        }
        assert!(LocalSubnet::new(HOST, Ipv4Addr::UNSPECIFIED).is_err());
        assert!(LocalSubnet::new(HOST, Ipv4Addr::new(255, 0, 255, 0)).is_err());
        let receiver = LanShare::default();
        let issued = receiver.begin_with_lifetime(HOST, MASK, Duration::from_millis(20)).unwrap();
        let end = Instant::now() + Duration::from_secs(2);
        while receiver.status().unwrap().phase != "expired" {
            assert!(Instant::now() < end);
            thread::sleep(Duration::from_millis(4));
        }
        assert!(invitation_endpoint(&issued.code).is_err());
        assert!(invitation_endpoint("https://192.168.1.1").is_err());
    }

    #[test]
    fn lan_fake_identity_or_token_cannot_start_an_offer_and_rejection_stops_it() {
        let receiver = LanShare::default();
        let code = receiver.begin_receive(HOST, MASK).unwrap().code;
        let mut forged = Invite::parse(&code).unwrap();
        forged.fingerprint[0] ^= 1;
        assert!(send(&forged.encode(), "", SCORE).unwrap_err().contains("身份校验"));
        let mut forged = Invite::parse(&code).unwrap();
        forged.token[0] ^= 1;
        assert!(send(&forged.encode(), "", SCORE).is_err());
        assert_eq!(receiver.status().unwrap().phase, "listening");
        let sending = thread::spawn(move || send(&code, "", SCORE));
        let offer = wait_for_offer(&receiver);
        assert!(receiver.reject("stale offer").is_err());
        receiver.reject(&offer.id).unwrap();
        assert!(sending.join().unwrap().is_err());
        assert_eq!(receiver.status().unwrap().phase, "cancelled");
    }

    #[test]
    fn lan_corrupt_bytes_are_not_committed_even_after_approval() {
        let receiver = LanShare::default();
        let issued = receiver.begin_receive(HOST, MASK).unwrap();
        let sending = thread::spawn(move || {
            let invite = Invite::parse(&issued.code).unwrap();
            let mut stream = connect(&invite).unwrap();
            announce(&mut stream, &invite.token, "Loopback fixture", SCORE).unwrap();
            let mut answer = [0];
            stream.read_exact(&mut answer).unwrap();
            assert_eq!(&answer, APPROVED);
            let mut payload = SCORE.to_vec();
            payload[0] ^= 1;
            stream.write_all(&payload).unwrap();
            stream.flush().unwrap();
            stream.read_exact(&mut answer).unwrap();
            assert_eq!(&answer, DECLINED);
        });
        let offer = wait_for_offer(&receiver);
        assert!(receiver.accept(&offer.id, |_| panic!("damaged data must never reach storage"))
            .unwrap_err().contains("不一致"));
        sending.join().unwrap();
    }
}
