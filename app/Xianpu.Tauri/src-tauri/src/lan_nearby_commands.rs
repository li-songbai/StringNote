//! Foreground, opt-in mDNS rendezvous for nearby transfers.
use crate::{
    lan_commands::{Interface, local_interfaces, on_subnet, select_nearby_interface},
    lan_discovery::{self, Advertisement, DiscoveredPeer},
    lan_nearby::{NearbyStatus as EngineStatus, NearbyTransfer, PayloadKind},
    lan_nearby_files,
};
use serde::Serialize;
use std::{
    net::{Ipv4Addr, SocketAddrV4},
    path::PathBuf,
    sync::{
        Arc, Mutex,
        atomic::{AtomicU64, Ordering},
    },
    thread,
    time::{Duration, Instant},
};
use stringnote_library::Library;
use stringnote_score::Score;
use tauri::{AppHandle, Manager, State};

#[derive(Default)]
pub struct NearbyCommands(Arc<Service>);

#[derive(Default)]
struct Service {
    engine: NearbyTransfer,
    local: Mutex<Local>,
    sequence: AtomicU64,
    generation: AtomicU64,
}

#[derive(Default)]
struct Local {
    foreground: Option<Foreground>,
    ad: Option<Announced>,
    peers: Vec<DiscoveredPeer>,
    outgoing: Option<Outgoing>,
    last: Option<Job>,
    detail: Option<String>,
}

struct Foreground {
    interface: Interface,
    scratch: PathBuf,
    generation: u64,
    device_name: Option<String>,
}

struct Announced {
    device_id: String,
    endpoint: SocketAddrV4,
    fingerprint: [u8; 32],
    renewed: Instant,
    _handle: Option<Advertisement>,
}

struct Outgoing {
    id: String,
    title: String,
    kind: PayloadKind,
    preparing: bool,
}

// The bridge translates current native engine phases into stable UI phases.
#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Job {
    id: String,
    direction: &'static str,
    phase: &'static str,
    code: Option<String>,
    title: Option<String>,
    kind: Option<PayloadKind>,
    bytes: Option<u64>,
    transferred: Option<u64>,
    detail: Option<String>,
    imported: bool,
}

impl Job {
    fn outgoing(source: &Outgoing, phase: &'static str, detail: Option<String>) -> Self {
        Self {
            id: source.id.clone(),
            direction: "send",
            phase,
            code: None,
            title: Some(source.title.clone()),
            kind: Some(source.kind),
            bytes: None,
            transferred: None,
            detail,
            imported: false,
        }
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UiStatus {
    running: bool,
    device_id: Option<String>,
    job: Option<Job>,
    detail: Option<String>,
}

#[derive(Serialize)]
pub struct Queued {
    id: String,
}

fn scratch_for(app: &AppHandle) -> Result<PathBuf, String> {
    let path = app
        .path()
        .app_cache_dir()
        .map_err(|error| error.to_string())?
        .join("nearby-transfer");
    std::fs::create_dir_all(&path).map_err(|error| error.to_string())?;
    if let Ok(files) = std::fs::read_dir(&path) {
        for entry in files.flatten().take(128) {
            let name = entry.file_name();
            let name = name.to_string_lossy();
            if (name.starts_with("incoming-") || name.starts_with("outgoing-"))
                && entry.file_type().is_ok_and(|ty| ty.is_file())
                && entry
                    .metadata()
                    .and_then(|value| value.modified())
                    .ok()
                    .and_then(|time| time.elapsed().ok())
                    .is_some_and(|age| age > Duration::from_secs(12 * 60 * 60))
            {
                let _ = std::fs::remove_file(entry.path());
            }
        }
    }
    Ok(path)
}

fn hex(data: &[u8]) -> String {
    data.iter().map(|byte| format!("{byte:02x}")).collect()
}

fn fingerprint(value: &str) -> Result<[u8; 32], String> {
    if value.len() != 64
        || !value
            .bytes()
            .all(|b| b.is_ascii_digit() || matches!(b, b'a'..=b'f'))
    {
        return Err("附近设备的连接身份无效。".into());
    }
    let mut bytes = [0; 32];
    for (index, byte) in bytes.iter_mut().enumerate() {
        *byte = u8::from_str_radix(&value[index * 2..index * 2 + 2], 16)
            .map_err(|_| "附近设备的连接身份无效。")?;
    }
    Ok(bytes)
}

impl EngineStatus {
    fn public(&self, local: &Local) -> Option<Job> {
        let direction = if local.outgoing.is_some()
            || self.role.is_some_and(|r| matches!(r, "send" | "sender"))
        {
            "send"
        } else {
            "receive"
        };
        let phase = match self.phase {
            "connecting" => "waiting",
            "pairing" => "verify",
            "waitingForPeer" | "awaitingRemoteApproval" => "waiting",
            "awaitingApproval" => "offer",
            "sending" | "receiving" | "committing" => "transfer",
            "sent" | "received" => "complete",
            "cancelled" => "cancelled",
            "expired" | "failed" => "failed",
            _ => return None,
        };
        let pick_id = self.id.clone();
        let id = local
            .outgoing
            .as_ref()
            .map(|outgoing| outgoing.id.clone())
            .or(pick_id)
            .or_else(|| local.last.as_ref().map(|last| last.id.clone()))
            .or_else(|| self.imported_id.clone())?;
        Some(Job {
            id,
            direction,
            phase,
            code: self.pairing.as_ref().map(|pair| pair.code.clone()),
            title: self
                .offer
                .as_ref()
                .map(|offer| offer.title.clone())
                .or_else(|| {
                    local
                        .outgoing
                        .as_ref()
                        .map(|outgoing| outgoing.title.clone())
                }),
            kind: self
                .offer
                .as_ref()
                .map(|offer| offer.kind)
                .or_else(|| local.outgoing.as_ref().map(|outgoing| outgoing.kind)),
            bytes: self
                .offer
                .as_ref()
                .map(|offer| offer.bytes)
                .or((self.total_bytes > 0).then_some(self.total_bytes)),
            transferred: (self.total_bytes > 0).then_some(self.bytes_transferred),
            detail: self.detail.clone(),
            imported: self.phase == "received",
        })
    }
}

impl Service {
    fn native(&self) -> Result<EngineStatus, String> {
        self.engine.status()
    }

    fn stop(&self) {
        self.generation.fetch_add(1, Ordering::AcqRel);
        if let Ok(mut local) = self.local.lock() {
            local.foreground = None;
            local.ad = None;
            local.peers.clear();
            local.outgoing = None;
            local.last = None;
            local.detail = None;
            let _ = self.engine.cancel();
        }
    }

    fn refresh_ad(&self, local: &mut Local) -> Result<(), String> {
        let Some(stay) = local.foreground.as_ref() else {
            return Ok(());
        };
        let state = self.native()?;
        if local
            .outgoing
            .as_ref()
            .is_some_and(|outgoing| outgoing.preparing)
        {
            return Ok(());
        }
        if let Some(mut job) = state.public(local) {
            if let Some(before) = local.last.as_ref().filter(|before| before.id == job.id) {
                if job.title.is_none() {
                    job.title.clone_from(&before.title);
                }
                if job.kind.is_none() {
                    job.kind = before.kind;
                }
                if job.bytes.is_none() {
                    job.bytes = before.bytes;
                }
            }
            let done = matches!(job.phase, "complete" | "cancelled" | "failed");
            if job.direction == "receive"
                && done
                && !job.imported
                && local.last.as_ref().is_none_or(|last| last.id != job.id)
            {
                // Idle listener expiry is not a failed song transfer.
            } else if local.last.as_ref().is_none_or(|last| {
                last.id != job.id || !matches!(last.phase, "complete" | "cancelled" | "failed")
            }) {
                local.last = Some(job);
            }
            if done {
                local.outgoing = None;
            }
        }
        if state.phase == "listening" {
            if let Some(ad) = local.ad.as_mut()
                && ad.renewed.elapsed() >= Duration::from_secs(32)
            {
                ad._handle.take();
                ad._handle =
                    lan_discovery::publish_nearby(&ad.device_id, ad.endpoint, ad.fingerprint, stay.device_name.as_deref()).ok();
                ad.renewed = Instant::now();
                local.detail = ad
                    ._handle
                    .is_none()
                    .then(|| "无法发布附近设备。请检查网络权限，或使用连接二维码。".into());
            }
            return Ok(());
        }
        local.ad.take();
        if !matches!(
            state.phase,
            "idle" | "sent" | "received" | "cancelled" | "expired" | "failed"
        ) {
            return Ok(());
        }
        let id = self.engine.start_receive(
            stay.interface.ip,
            stay.interface.mask,
            stay.scratch.clone(),
        )?;
        let endpoint = SocketAddrV4::new(stay.interface.ip, id.port);
        let pin = fingerprint(&id.fingerprint)?;
        let handle = lan_discovery::publish_nearby(&id.device_id, endpoint, pin, stay.device_name.as_deref()).ok();
        local.detail = handle
            .is_none()
            .then(|| "无法发布附近设备。请检查网络权限，或使用连接二维码。".into());
        local.ad = Some(Announced {
            device_id: id.device_id,
            endpoint,
            fingerprint: pin,
            renewed: Instant::now(),
            _handle: handle,
        });
        Ok(())
    }

    fn watch(self: &Arc<Self>, generation: u64) -> Result<(), String> {
        let weak = Arc::downgrade(self);
        thread::Builder::new()
            .name("nearby-visible".into())
            .spawn(move || {
                loop {
                    thread::sleep(Duration::from_millis(700));
                    let Some(service) = weak.upgrade() else {
                        break;
                    };
                    let Ok(mut local) = service.local.lock() else {
                        break;
                    };
                    let Some(stay) = local.foreground.as_ref() else {
                        break;
                    };
                    if stay.generation != generation {
                        break;
                    }
                    if !local_interfaces().is_ok_and(|ifs| ifs.contains(&stay.interface)) {
                        local.ad.take();
                        local.peers.clear();
                        local.outgoing = None;
                        local.foreground = None;
                        local.detail = Some("网络已变化，请重新打开附近设备发现。".into());
                        let _ = service.engine.cancel();
                        break;
                    }
                    if let Err(detail) = service.refresh_ad(&mut local) {
                        local.detail = Some(detail);
                        // Keep QR available; retry no faster than the monitor cadence and never in background.
                        if local.ad.is_none()
                            && local.outgoing.is_none()
                            && service.native().is_ok_and(|value| value.phase == "idle")
                        {
                            local.foreground = None;
                            break;
                        }
                    }
                }
            })
            .map(|_| ())
            .map_err(|_| "无法启动附近设备生命周期监视。".to_owned())
    }
}

impl NearbyCommands {
    pub fn stop(&self) {
        self.0.stop();
    }
}

#[tauri::command(async)]
pub async fn nearby_start(app: AppHandle, bind_ip: Option<Ipv4Addr>, device_name: Option<String>) -> Result<UiStatus, String> {
    let device_name = device_name.as_deref().map(|name| {
        lan_discovery::nearby_device_name(name).map(str::to_owned).ok_or("设备名称无效。")
    }).transpose()?;
    let state = app.state::<NearbyCommands>();
    let service = Arc::clone(&state.0);
    let before = service.generation.load(Ordering::Acquire);
    tauri::async_runtime::spawn_blocking(move || {
        let interface = select_nearby_interface(bind_ip)?;
        let scratch = scratch_for(&app)?;
        let mut local = service.local.lock().map_err(|error| error.to_string())?;
        if service.generation.load(Ordering::Acquire) != before {
            return Err("已停止附近发现。".into());
        }
        if local.foreground.is_none() {
            let generation = service.sequence.fetch_add(1, Ordering::Relaxed);
            local.foreground = Some(Foreground {
                interface,
                scratch,
                generation,
                device_name,
            });
            local.last = None;
            if let Err(error) = service.refresh_ad(&mut local) {
                local.foreground = None;
                local.ad = None;
                let _ = service.engine.cancel();
                return Err(error);
            }
            if let Err(error) = service.watch(generation) {
                local.foreground = None;
                local.ad = None;
                let _ = service.engine.cancel();
                return Err(error);
            }
        }
        status(&service, &local)
    })
    .await
    .map_err(|_| "无法开启附近设备发现。".to_owned())?
}

fn status(service: &Service, local: &Local) -> Result<UiStatus, String> {
    let visible = if let Some(outgoing) = local.outgoing.as_ref().filter(|entry| entry.preparing) {
        Some(Job::outgoing(
            outgoing,
            "waiting",
            Some("正在准备要发送的文件。".into()),
        ))
    } else {
        let state = service.native()?;
        let current = state.public(local).filter(|job| {
            job.direction == "send"
                || job.imported
                || !matches!(job.phase, "failed" | "cancelled")
                || local.last.as_ref().is_some_and(|last| last.id == job.id)
        });
        match (current, local.last.clone()) {
            (Some(mut job), Some(last)) if job.id == last.id => {
                if job.title.is_none() {
                    job.title = last.title;
                }
                if job.kind.is_none() {
                    job.kind = last.kind;
                }
                if job.bytes.is_none() {
                    job.bytes = last.bytes;
                }
                Some(job)
            }
            (Some(job), _) => Some(job),
            (None, last) => last,
        }
    };
    Ok(UiStatus {
        running: local.foreground.is_some(),
        device_id: local.ad.as_ref().map(|ad| ad.device_id.clone()),
        job: visible,
        detail: local.detail.clone(),
    })
}

#[tauri::command]
pub fn nearby_status(state: State<'_, NearbyCommands>) -> Result<UiStatus, String> {
    let local = state.0.local.lock().map_err(|error| error.to_string())?;
    status(&state.0, &local)
}

#[tauri::command(async)]
pub async fn nearby_rename(app: AppHandle, device_name: String) -> Result<(), String> {
    let name = lan_discovery::nearby_device_name(&device_name)
        .ok_or("设备名称无效。")?.to_owned();
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<NearbyCommands>();
        let mut local = state.0.local.lock().map_err(|error| error.to_string())?;
        let Some(stay) = local.foreground.as_mut() else { return Ok(()); };
        stay.device_name = Some(name);
        if let Some(ad) = local.ad.as_mut() {
            // Force an ad refresh without recreating the listener or pairing identity.
            ad.renewed = Instant::now().checked_sub(Duration::from_secs(32)).unwrap_or(ad.renewed);
        }
        state.0.refresh_ad(&mut local)
    }).await.map_err(|_| "无法更新设备名称。".to_owned())?
}

#[tauri::command]
pub fn nearby_stop(state: State<'_, NearbyCommands>) {
    state.stop();
}

#[tauri::command(async)]
pub async fn nearby_list(app: AppHandle) -> Result<Vec<DiscoveredPeer>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<NearbyCommands>();
        let ifs = local_interfaces()?;
        let mut peers = lan_discovery::discover_nearby()?;
        let mut local = state.0.local.lock().map_err(|error| error.to_string())?;
        let interface = local
            .foreground
            .as_ref()
            .ok_or("请先开启附近设备发现。")?
            .interface;
        if !ifs.contains(&interface) {
            return Err("当前网络已切换，请重新开启附近发现。".into());
        }
        peers.retain(|peer| {
            peer.is_fresh()
                && !ifs.iter().any(|iface| iface.ip == *peer.endpoint.ip())
                && on_subnet(interface, *peer.endpoint.ip())
                && local
                    .ad
                    .as_ref()
                    .is_none_or(|own| own.device_id != peer.device_id)
        });
        local.peers.clone_from(&peers);
        Ok(peers)
    })
    .await
    .map_err(|_| "查找附近设备未完成。".to_owned())?
}

#[tauri::command(async)]
pub async fn nearby_send(
    app: AppHandle,
    device_id: String,
    kind: PayloadKind,
    id: String,
    revision: i64,
    score: Option<Score>,
) -> Result<Queued, String> {
    let service = Arc::clone(&app.state::<NearbyCommands>().0);
    let mut local = service.local.lock().map_err(|error| error.to_string())?;
    if local.outgoing.is_some() {
        return Err("已有一笔附近传输。".into());
    }
    let Foreground {
        scratch,
        generation,
        interface,
        ..
    } = local.foreground.as_ref().ok_or("请先开启附近设备发现。")?;
    let scratch = scratch.clone();
    let generation = *generation;
    let interface = *interface;
    let peer = local
        .peers
        .iter()
        .find(|peer| peer.device_id == device_id && peer.is_fresh())
        .cloned()
        .ok_or("该设备已不在附近，请刷新列表。")?;
    if !local_interfaces()?.contains(&interface) || !on_subnet(interface, *peer.endpoint.ip()) {
        return Err("对方已不在同一个局域网，请刷新。".into());
    }
    service.engine.suspend_idle_receive()?;
    local.last = None;
    local.ad = None;
    let request_id = format!("out-{}", service.sequence.fetch_add(1, Ordering::Relaxed));
    local.outgoing = Some(Outgoing {
        id: request_id.clone(),
        kind,
        preparing: true,
        title: score
            .as_ref()
            .map_or_else(|| "当前曲谱".into(), |value| value.title.clone()),
    });
    drop(local);
    let pending = request_id.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let library = app.state::<Mutex<Library>>();
        let staged = lan_nearby_files::prepare(&scratch, &library, &id, revision, score, kind);
        let Ok(mut local) = service.local.lock() else {
            return;
        };
        if local
            .foreground
            .as_ref()
            .is_none_or(|stay| stay.generation != generation)
        {
            return;
        }
        let Some(outgoing) = local
            .outgoing
            .as_mut()
            .filter(|outgoing| outgoing.id == pending)
        else {
            return;
        };
        let result = staged.and_then(|(title, file)| {
            if !peer.is_fresh() || !local_interfaces()?.contains(&interface) {
                return Err("对方设备已离线或本机网络已变化，请刷新列表。".into());
            }
            outgoing.title = title;
            service.engine.start_send(
                peer.endpoint,
                &hex(&peer.fingerprint),
                kind,
                &outgoing.title,
                file,
            )
        });
        match result {
            Ok(()) => outgoing.preparing = false,
            Err(error) => {
                local.last = Some(Job::outgoing(outgoing, "failed", Some(error)));
                local.outgoing = None;
            }
        }
    });
    Ok(Queued { id: request_id })
}

#[tauri::command]
pub fn nearby_verify(
    state: State<'_, NearbyCommands>,
    id: String,
    accept: bool,
) -> Result<(), String> {
    let status = state.0.native()?;
    let local = state.0.local.lock().map_err(|error| error.to_string())?;
    let pairing = status.pairing.ok_or("没有需要核验的连接。")?;
    if local
        .outgoing
        .as_ref()
        .map_or(pairing.id.as_str(), |job| job.id.as_str())
        != id
    {
        return Err("这个连接已结束，请重新选择对方设备。".into());
    }
    if accept {
        state.0.engine.confirm(&pairing.id, &pairing.code)
    } else {
        state.0.engine.cancel()
    }
}

#[tauri::command(async)]
pub async fn nearby_decide(app: AppHandle, id: String, accept: bool) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<NearbyCommands>();
        if state.0.native()?.offer.is_none_or(|offer| offer.id != id) {
            return Err("这个发送请求已结束。".into());
        }
        if !accept {
            return state.0.engine.cancel();
        }
        let library = app.state::<Mutex<Library>>();
        state.0.engine.accept(&id, |offer, file| {
            lan_nearby_files::import(&library, offer, file)
        })?;
        Ok(())
    })
    .await
    .map_err(|_| "接收未完成。".to_owned())?
}

#[tauri::command]
pub fn nearby_cancel(state: State<'_, NearbyCommands>, id: String) -> Result<(), String> {
    let mut local = state.0.local.lock().map_err(|error| error.to_string())?;
    if let Some(outgoing) = local
        .outgoing
        .as_ref()
        .filter(|outgoing| outgoing.id == id && outgoing.preparing)
    {
        local.last = Some(Job::outgoing(outgoing, "cancelled", None));
        local.outgoing = None;
        return Ok(());
    }
    let native = state.0.native()?;
    if native.public(&local).is_none_or(|job| job.id != id) {
        return Ok(());
    }
    state.0.engine.cancel()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn emits_durable_receive_even_when_no_progress_was_polled() {
        let native = EngineStatus {
            id: Some("current-transfer".into()),
            phase: "received",
            role: Some("receiver"),
            pairing: None,
            offer: None,
            imported_id: Some("new-library-row".into()),
            detail: None,
            bytes_transferred: 512,
            total_bytes: 512,
        };
        let view = native.public(&Local::default()).unwrap();
        assert_eq!(view.id, "current-transfer");
        assert_eq!(view.direction, "receive");
        assert_eq!(view.phase, "complete");
        assert!(view.imported);
    }

    #[test]
    fn outgoing_ui_id_does_not_change_during_pairing() {
        let local = Local {
            outgoing: Some(Outgoing {
                id: "local-request".into(),
                title: "Test".into(),
                kind: PayloadKind::PracticePack,
                preparing: false,
            }),
            ..Local::default()
        };
        let native = EngineStatus {
            id: Some("protocol-id".into()),
            phase: "pairing",
            role: Some("sender"),
            pairing: Some(crate::lan_nearby::Pairing {
                id: "protocol-id".into(),
                code: "00123456".into(),
            }),
            offer: None,
            imported_id: None,
            detail: None,
            bytes_transferred: 0,
            total_bytes: 512,
        };
        let view = native.public(&local).unwrap();
        assert_eq!(view.id, "local-request");
        assert_eq!(view.code.as_deref(), Some("00123456"));
        assert!(!view.imported);
    }
}
