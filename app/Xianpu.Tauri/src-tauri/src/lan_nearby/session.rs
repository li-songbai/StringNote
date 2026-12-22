use super::types::*;
use super::{HANDSHAKE, IDLE_SESSION_LIFETIME, LIFETIME, MAX_SESSION_ITEMS};
use std::{
    collections::{HashSet, VecDeque},
    net::{Shutdown, TcpStream},
    sync::{Arc, Condvar, Mutex, MutexGuard, atomic::AtomicU64},
    time::{Duration, Instant},
};
use tempfile::NamedTempFile;

#[derive(Clone, Copy, Eq, PartialEq)]
pub(super) enum Role {
    Sender,
    Receiver,
}

pub(super) enum Phase {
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
    pub(super) fn name(&self) -> &'static str {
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

    pub(super) fn active(&self) -> bool {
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

    pub(super) fn error(&self) -> String {
        match self {
            Self::Disconnected => "附近连接已断开。".into(),
            Self::Cancelled => "附近互传已取消。".into(),
            Self::Expired => "附近互传已超时，请重新配对。".into(),
            Self::Failed(error) => error.clone(),
            _ => "没有等待此操作的附近互传会话。".into(),
        }
    }
}

pub(super) struct PendingBatch {
    pub(super) batch_id: String,
    pub(super) items: Vec<QueuedSendItem>,
}

pub(super) struct PendingCommit {
    pub(super) item_id: String,
    pub(super) offer: NearbyOffer,
    pub(super) file: NamedTempFile,
}

pub(super) struct Progress {
    pub(super) phase: Phase,
    pub(super) socket: Option<TcpStream>,
    pub(super) deadline: Instant,
    pub(super) protocol_v2: bool,
    pub(super) disconnect_requested: bool,
    pub(super) abort_item_ids: HashSet<String>,
    pub(super) pending_batches: VecDeque<PendingBatch>,
    pub(super) batch_decision: Option<(String, Vec<String>)>,
    pub(super) pending_commit: Option<PendingCommit>,
    pub(super) commit_result: Option<(String, Result<String, String>)>,
    pub(super) committing_item: bool,
    pub(super) items: Vec<TransferItemRecord>,
    pub(super) active_item_id: Option<String>,
}

pub(super) struct Session {
    pub(super) id: String,
    pub(super) role: Role,
    pub(super) progress: Mutex<Progress>,
    pub(super) changed: Condvar,
    pub(super) bytes: AtomicU64,
    pub(super) total: AtomicU64,
}

impl Session {
    pub(super) fn new(id: String, role: Role, phase: Phase, total: u64) -> Arc<Self> {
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

    pub(super) fn lock(&self) -> Result<MutexGuard<'_, Progress>, String> {
        self.progress
            .lock()
            .map_err(|_| "附近互传会话不可用。".into())
    }

    pub(super) fn set(&self, progress: &mut Progress, phase: Phase) {
        progress.phase = phase;
        self.changed.notify_all();
    }

    pub(super) fn stop(&self, progress: &mut Progress, phase: Phase) {
        progress.pending_commit = None;
        progress.pending_batches.clear();
        progress.batch_decision = None;
        self.set(progress, phase);
        if let Some(socket) = progress.socket.take() {
            let _ = socket.shutdown(Shutdown::Both);
        }
    }

    pub(super) fn expire(&self, progress: &mut Progress) {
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

    pub(super) fn restore_idle(&self, progress: &mut Progress) {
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

    pub(super) fn live(&self, progress: &mut Progress) -> Result<(), String> {
        self.expire(progress);
        if progress.phase.active() {
            Ok(())
        } else {
            Err(progress.phase.error())
        }
    }

    pub(super) fn publish(&self, phase: Phase) -> Result<(), String> {
        let mut progress = self.lock()?;
        self.live(&mut progress)?;
        self.set(&mut progress, phase);
        Ok(())
    }

    pub(super) fn refresh_idle_deadline(&self, progress: &mut Progress) {
        let window = if progress.protocol_v2 {
            IDLE_SESSION_LIFETIME
        } else {
            LIFETIME
        };
        progress.deadline = Instant::now() + window;
    }

    pub(super) fn record_items(&self, progress: &mut Progress, entries: Vec<TransferItemRecord>) {
        progress.items.extend(entries);
        if progress.items.len() > MAX_SESSION_ITEMS {
            let excess = progress.items.len() - MAX_SESSION_ITEMS;
            progress.items.drain(..excess);
        }
        self.changed.notify_all();
    }

    pub(super) fn update_item(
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

    pub(super) fn set_socket(&self, socket: &TcpStream) -> Result<Instant, String> {
        let mut progress = self.lock()?;
        self.live(&mut progress)?;
        progress.socket = Some(socket.try_clone().map_err(|_| "无法管理附近连接。")?);
        Ok(progress.deadline)
    }

    pub(super) fn begin_probe(&self, socket: &TcpStream) -> Result<Instant, String> {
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

    pub(super) fn finish_probe(&self, code: String) -> Result<Instant, String> {
        let mut progress = self.lock()?;
        self.live(&mut progress)?;
        if !matches!(progress.phase, Phase::Probing(_)) {
            return Err(progress.phase.error());
        }
        progress.deadline = Instant::now() + LIFETIME;
        self.set(&mut progress, Phase::Pairing(code));
        Ok(progress.deadline)
    }

    pub(super) fn wait<'a>(&self, lock: MutexGuard<'a, Progress>) -> Result<MutexGuard<'a, Progress>, String> {
        let remaining = lock.deadline.saturating_duration_since(Instant::now());
        let (mut lock, _) = self
            .changed
            .wait_timeout(lock, remaining)
            .map_err(|_| "附近互传会话不可用。")?;
        self.expire(&mut lock);
        Ok(lock)
    }

    pub(super) fn wait_for<'a>(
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
