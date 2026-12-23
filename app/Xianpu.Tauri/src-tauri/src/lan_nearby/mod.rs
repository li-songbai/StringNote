//! Foreground nearby transfers. Discovery is an untrusted route and certificate hint;
//! manual verification authenticates a fresh TLS channel, not a device name.
//!
//! Protocol negotiation via TLS 1.3 ALPN:
//! - `stringnote-nearby/2`: persistent paired session supporting multi-song click-to-send
//!   and batch offers over a framed channel until explicit disconnect or 5-minute idle expiry.
//! - `stringnote-nearby/1`: legacy single-file transfer for compatibility with v2.0.5 peers.

mod receiver;
mod sender;
mod session;
mod types;
mod wire;
#[cfg(test)]
mod tests;

pub use types::*;

use crate::lan_share::{LocalSubnet, allowed_ip, device_id, score_title, server_config_with_alpns, unix_millis};
use receiver::receive;
use sender::{send_paired, send_v1_direct};
use session::{PendingBatch, Phase, Role, Session};
use std::{
    collections::HashSet,
    fs::File,
    net::{Ipv4Addr, SocketAddrV4, TcpListener},
    path::PathBuf,
    sync::{Arc, Mutex, atomic::Ordering},
    thread,
    time::{Duration, Instant},
};
use subtle::ConstantTimeEq;
use tempfile::NamedTempFile;
use wire::{ensure_length, hex, parse_pin, random_nonce, validate_item_id};

pub(super) const ALPN_V1: &[u8] = b"stringnote-nearby/1";
pub(super) const ALPN_V2: &[u8] = b"stringnote-nearby/2";
pub(super) const EXPORTER: &[u8] = b"EXPORTER-StringNote-Nearby-SAS-v1";
pub(super) const LIFETIME: Duration = Duration::from_secs(180);
pub(super) const IDLE_SESSION_LIFETIME: Duration = Duration::from_secs(300);
pub(super) const TRANSFER_IO_TIMEOUT: Duration = Duration::from_secs(120);
pub(super) const HANDSHAKE: Duration = Duration::from_secs(4);
pub(super) const HEARTBEAT_INTERVAL: Duration = Duration::from_secs(15);
pub(super) const HEARTBEAT_TIMEOUT: Duration = Duration::from_secs(45);
pub(super) const POLL_INTERVAL: Duration = Duration::from_millis(100);
pub(super) const BUFFER_BYTES: usize = 64 * 1024;
pub(super) const MAX_FRAME_PAYLOAD: usize = 128 * 1024;
pub(super) const MAX_TITLE_BYTES: usize = 512;
pub(super) const MAX_ITEM_ID_BYTES: usize = 64;
pub(super) const MAX_BATCH_ITEMS: usize = 50;
pub(super) const MAX_SESSION_ITEMS: usize = 200;
pub(super) const OFFER_SIZE_SLACK_BYTES: u64 = 512 * 1024;
pub(super) const HEADER_BYTES: usize = 43;
pub(super) const CONFIRMED: u8 = b'Y';
pub(super) const READY: u8 = b'R';
pub(super) const COMMITTED: u8 = b'K';
pub(super) const DECLINED: u8 = b'N';
pub(super) const END: &[u8; 4] = b"SNE!";

pub(super) const FRAME_BATCH_OFFER: u8 = 0x01;
pub(super) const FRAME_BATCH_DECISION: u8 = 0x02;
pub(super) const FRAME_ITEM_START: u8 = 0x03;
pub(super) const FRAME_DATA_CHUNK: u8 = 0x04;
pub(super) const FRAME_ITEM_END: u8 = 0x05;
pub(super) const FRAME_ITEM_ABORT: u8 = 0x06;
pub(super) const FRAME_ITEM_RESULT: u8 = 0x08;
pub(super) const FRAME_PING: u8 = 0x09;
pub(super) const FRAME_PONG: u8 = 0x0A;
pub(super) const FRAME_DISCONNECT: u8 = 0xFF;

#[derive(Default)]
pub struct NearbyTransfer(Mutex<Option<Arc<Session>>>);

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
