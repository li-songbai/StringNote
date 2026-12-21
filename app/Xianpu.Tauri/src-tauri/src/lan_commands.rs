//! Tauri boundary for score-only LAN transfer. Neither discovery nor import activates playback.
use crate::{lan_discovery, lan_share};
use serde::Serialize;
use std::{
    net::{Ipv4Addr, SocketAddrV4},
    sync::{
        Arc, Mutex,
        atomic::{AtomicU64, Ordering},
    },
    thread,
    time::Duration,
};
use stringnote_library::Library;
use stringnote_score::{PracticePack, Score, decode_score_file};
use tauri::State;

#[derive(Default)]
pub struct LanCommands(Arc<LocalShare>);

#[derive(Default)]
struct LocalShare {
    transfer: lan_share::LanShare,
    generation: AtomicU64,
    session: Mutex<Option<NetworkSession>>,
}

struct NetworkSession {
    device_id: String,
    interface: Interface,
    announcement: Option<lan_discovery::Advertisement>,
}

#[derive(Clone, Copy, Eq, PartialEq)]
pub(crate) struct Interface {
    pub(crate) ip: Ipv4Addr,
    pub(crate) mask: Ipv4Addr,
}

#[derive(Serialize)]
pub struct LanInterface {
    ip: String,
    label: String,
    automatic: bool,
}

#[derive(Serialize)]
pub struct Started {
    invite: String,
    device_id: String,
    expires_at: u64,
    discovery_available: bool,
    bind_ip: Ipv4Addr,
}

#[derive(Serialize)]
pub struct ReceiverStatus {
    running: bool,
    phase: &'static str,
    incoming: Option<lan_share::LanOffer>,
    detail: Option<String>,
}

#[derive(Serialize)]
pub struct DecisionResult {
    imported: bool,
    title: Option<String>,
}

fn lan_ip(ip: Ipv4Addr) -> bool {
    ip.is_private() || (ip.is_link_local() && !matches!(ip.octets()[2], 0 | 255))
}

fn mask_valid(mask: Ipv4Addr) -> bool {
    let n = u32::from(mask);
    n.count_ones() >= 8 && n.count_ones() <= 31 && n.leading_ones() == n.count_ones()
}

pub(crate) fn on_subnet(interface: Interface, ip: Ipv4Addr) -> bool {
    lan_ip(ip)
        && (u32::from(interface.ip) & u32::from(interface.mask))
            == (u32::from(ip) & u32::from(interface.mask))
}

#[derive(Clone)]
struct InterfaceChoice {
    interface: Interface,
    label: String,
    physical: bool,
}

pub(crate) const LAN_CHOOSE_NETWORK: &str = "检测到多个本地网络，请选择用于互传的 Wi-Fi 或网线。";

fn select_automatic(choices: &[InterfaceChoice], prefer_physical: bool) -> Option<Interface> {
    let first = choices.first()?;
    if choices.len() == 1 || !prefer_physical {
        return Some(first.interface);
    }
    let mut physical = choices.iter().filter(|choice| choice.physical);
    let preferred = physical.next()?;
    physical.next().is_none().then_some(preferred.interface)
}

#[cfg(windows)]
fn interface_label(adapter: &if_addrs::Interface, ip: Ipv4Addr) -> (String, bool) {
    use windows_sys::Win32::NetworkManagement::IpHelper::{GetIfEntry2, MIB_IF_ROW2};
    let Some(index) = adapter.index else {
        return (ip.to_string(), false);
    };
    let mut row = MIB_IF_ROW2 { InterfaceIndex: index, ..Default::default() };
    // Windows identifies the adapter by its interface index and fills this writable row.
    if unsafe { GetIfEntry2(&mut row) } != 0 {
        return (ip.to_string(), false);
    }
    // The first flag is HardwareInterface. Only IEEE 802.11 (71) and Ethernet (6)
    // physical adapters are preferred; virtual Ethernet can also report type 6.
    let physical = row.InterfaceAndOperStatusFlags._bitfield & 1 != 0
        && matches!(row.Type, 6 | 71)
        && adapter.is_oper_up();
    let length = row.Alias.iter().position(|unit| *unit == 0).unwrap_or(row.Alias.len());
    let alias: String = String::from_utf16_lossy(&row.Alias[..length])
        .chars().filter(|ch| !ch.is_control()).take(40).collect();
    let medium = match (physical, row.Type) {
        (true, 71) => "Wi-Fi",
        (true, _) => "网线",
        _ => "其他网络",
    };
    let alias = alias.trim();
    let label = if alias.is_empty() || alias.eq_ignore_ascii_case(medium) {
        format!("{medium} · {ip}")
    } else {
        format!("{medium} · {alias} · {ip}")
    };
    (label, physical)
}

#[cfg(not(windows))]
fn interface_label(_adapter: &if_addrs::Interface, ip: Ipv4Addr) -> (String, bool) {
    (ip.to_string(), false)
}

fn interface_choices() -> Result<Vec<InterfaceChoice>, String> {
    use if_addrs::IfAddr;
    let mut result: Vec<_> = if_addrs::get_if_addrs()
        .map_err(|_| "无法读取本机局域网接口。".to_owned())?
        .into_iter()
        .filter_map(|adapter| match &adapter.addr {
            IfAddr::V4(address) if lan_ip(address.ip) && mask_valid(address.netmask) => {
                let (label, physical) = interface_label(&adapter, address.ip);
                Some(InterfaceChoice {
                    interface: Interface { ip: address.ip, mask: address.netmask },
                    label,
                    physical,
                })
            }
            _ => None,
        })
        .collect();
    result.sort_by_key(|entry| (!entry.physical, entry.interface.ip.is_link_local(), entry.interface.ip, entry.interface.mask));
    let mut seen = std::collections::HashSet::new();
    result.retain(|entry| seen.insert(entry.interface.ip));
    Ok(result)
}

pub(crate) fn local_interfaces() -> Result<Vec<Interface>, String> {
    Ok(interface_choices()?.into_iter().map(|choice| choice.interface).collect())
}

pub(crate) fn select_nearby_interface(bind_ip: Option<Ipv4Addr>) -> Result<Interface, String> {
    let choices = interface_choices()?;
    if let Some(ip) = bind_ip {
        return choices.into_iter().find(|choice| choice.interface.ip == ip)
            .map(|choice| choice.interface)
            .ok_or_else(|| "所选本地网络已不可用，请重新选择。".into());
    }
    if choices.is_empty() {
        return Err("没有可用的局域网 IPv4 地址。".into());
    }
    select_automatic(&choices, cfg!(windows)).ok_or_else(|| LAN_CHOOSE_NETWORK.into())
}

#[cfg(test)]
#[test]
fn automatic_prefers_one_real_network_without_guessing_between_multiple() {
    fn choice(ip: [u8; 4], physical: bool) -> InterfaceChoice {
        InterfaceChoice {
            interface: Interface { ip: ip.into(), mask: [255, 255, 255, 0].into() },
            label: String::new(),
            physical,
        }
    }
    let tunnel = choice([10, 105, 202, 49], false);
    let wifi = choice([192, 168, 10, 3], true);
    let lan = choice([192, 168, 100, 3], true);
    assert!(select_automatic(&[], true).is_none());
    assert!(select_automatic(std::slice::from_ref(&tunnel), true).is_some());
    assert_eq!(
        select_automatic(&[tunnel.clone(), wifi.clone()], true).map(|entry| entry.ip),
        Some(wifi.interface.ip)
    );
    assert!(select_automatic(&[wifi, lan], true).is_none());
    assert!(select_automatic(&[tunnel, choice([10, 9, 0, 2], false)], true).is_none());
}

fn active_phase(phase: &str) -> bool {
    matches!(
        phase,
        "listening" | "awaitingApproval" | "receiving" | "committing"
    )
}

fn store_lan_score(library: &Mutex<Library>, bytes: &[u8]) -> Result<(String, String), String> {
    // Unlike import_score, no activation, no audio/backing, and Library::import uses a fresh ID.
    let score = decode_score_file(bytes).map_err(|error| error.to_string())?;
    let mut library = library.lock().map_err(|error| error.to_string())?;
    let entry = library
        .import(PracticePack {
            score,
            audio: None,
            backing: None,
        })
        .map_err(|error| error.to_string())?;
    Ok((entry.id, entry.pack.score.title))
}

impl LocalShare {
    fn stop(&self) -> Result<(), String> {
        self.generation.fetch_add(1, Ordering::AcqRel);
        let mut session = self.session.lock().map_err(|error| error.to_string())?;
        session.take();
        self.transfer.cancel_receive()
    }
}

impl LanCommands {
    pub fn stop(&self) {
        let _ = self.0.stop();
    }
}

#[tauri::command(async)]
pub async fn lan_interfaces() -> Result<Vec<LanInterface>, String> {
    let choices = interface_choices()?;
    let automatic = select_automatic(&choices, cfg!(windows));
    Ok(choices.into_iter().map(|choice| LanInterface {
        ip: choice.interface.ip.to_string(),
        label: choice.label,
        automatic: automatic == Some(choice.interface),
    }).collect())
}

#[tauri::command(async)]
pub async fn lan_start(
    state: State<'_, LanCommands>,
    location: State<'_, crate::library_location::LibraryLocation>,
    bind_ip: Option<String>,
) -> Result<Started, String> {
    let share = Arc::clone(&state.0);
    if location.is_read_only() {
        return Err("当前曲库是只读副本，恢复为可写库后才能接收曲谱。".into());
    }
    let observed = share.generation.load(Ordering::Acquire);
    tauri::async_runtime::spawn_blocking(move || start(&share, bind_ip.as_deref(), observed))
        .await
        .map_err(|_| "无法启动局域网接收。".to_owned())?
}

fn start(share: &Arc<LocalShare>, bind_ip: Option<&str>, observed: u64) -> Result<Started, String> {
    let interfaces = local_interfaces()?;
    let interface = match bind_ip {
        Some(addr) => {
            let ip = addr
                .parse::<Ipv4Addr>()
                .map_err(|_| "局域网地址无效。".to_owned())?;
            interfaces.into_iter().find(|entry| entry.ip == ip)
        }
        None => interfaces.into_iter().next(),
    }
    .ok_or_else(|| "没有可用的本地 IPv4 网络。请连接 Wi-Fi 或网线后重试。".to_owned())?;

    let mut state = share.session.lock().map_err(|error| error.to_string())?;
    if share.generation.load(Ordering::Acquire) != observed {
        return Err("接收已取消，请在前台重试。".into());
    }
    if state.is_some()
        && !share
            .transfer
            .status()
            .is_ok_and(|status| active_phase(status.phase))
    {
        state.take();
    }
    if state.is_some() {
        return Err("已开启接收，请先停止当前会话。".into());
    }
    let invitation = share.transfer.begin_receive(interface.ip, interface.mask)?;
    let endpoint = SocketAddrV4::new(interface.ip, invitation.port);
    let announcement = lan_discovery::publish(&invitation.device_id, endpoint).ok();
    if share.generation.load(Ordering::Acquire) != observed {
        drop(announcement);
        let _ = share.transfer.cancel_receive();
        return Err("接收已取消，请在前台重试。".into());
    }
    let discovery_available = announcement.is_some();
    *state = Some(NetworkSession {
        device_id: invitation.device_id.clone(),
        interface,
        announcement,
    });
    let monitor = Arc::downgrade(share);
    let monitored_id = invitation.device_id.clone();
    if thread::Builder::new()
        .name("lan-share-monitor".into())
        .spawn(move || {
            loop {
                thread::sleep(Duration::from_millis(800));
                let Some(share) = monitor.upgrade() else {
                    break;
                };
                let Ok(mut guard) = share.session.lock() else {
                    break;
                };
                let Some(session) = guard.as_mut() else {
                    break;
                };
                if session.device_id != monitored_id {
                    break;
                }
                let same_network =
                    local_interfaces().is_ok_and(|current| current.contains(&session.interface));
                let status = share.transfer.status().ok();
                if status
                    .as_ref()
                    .is_none_or(|status| status.phase != "listening")
                {
                    session.announcement.take();
                }
                let still_running = status.is_some_and(|status| active_phase(status.phase));
                if !same_network || !still_running {
                    guard.take();
                    if !same_network {
                        let _ = share.transfer.cancel_receive();
                    }
                    break;
                }
            }
        })
        .is_err()
    {
        state.take();
        let _ = share.transfer.cancel_receive();
        return Err("无法启动局域网会话监视。".into());
    }

    Ok(Started {
        invite: invitation.code,
        device_id: invitation.device_id,
        expires_at: invitation.expires_at,
        discovery_available,
        bind_ip: interface.ip,
    })
}

#[tauri::command]
pub fn lan_poll(state: State<'_, LanCommands>) -> Result<ReceiverStatus, String> {
    let status = state.0.transfer.status()?;
    Ok(ReceiverStatus {
        running: active_phase(status.phase),
        phase: status.phase,
        incoming: status.offer,
        detail: status.detail,
    })
}

#[tauri::command]
pub fn lan_stop(state: State<'_, LanCommands>) -> Result<(), String> {
    state.0.stop()
}

#[tauri::command(async)]
pub async fn lan_discover() -> Result<Vec<lan_discovery::NearbyDevice>, String> {
    tauri::async_runtime::spawn_blocking(lan_discovery::discover)
        .await
        .map_err(|_| "无法搜寻附近设备。".to_owned())?
}

#[tauri::command(async)]
pub async fn lan_send(
    invite: String,
    score: Score,
    expected_device_id: Option<String>,
) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let endpoint = lan_share::invitation_endpoint(&invite)?;
        if let Some(expected) = expected_device_id
            && lan_share::invitation_device_id(&invite)? != expected
        {
            return Err("连接码不属于选中的设备。请重新选择设备或核对连接码。".into());
        }
        if !local_interfaces()?
            .into_iter()
            .any(|entry| on_subnet(entry, *endpoint.ip()))
        {
            return Err("对方不在当前可互访的 IPv4 局域网。请连接同一网络或改用文件。".into());
        }
        let bytes = serde_json::to_vec(&score).map_err(|error| error.to_string())?;
        lan_share::send(&invite, &score.title, &bytes)
    })
    .await
    .map_err(|_| "发送未完成。".to_owned())?
}

#[tauri::command(async)]
pub async fn lan_decide(
    app: tauri::AppHandle,
    id: String,
    accept: bool,
) -> Result<DecisionResult, String> {
    use tauri::Manager;
    tauri::async_runtime::spawn_blocking(move || {
        let commands = app.state::<LanCommands>();
        if !accept {
            commands.0.transfer.reject(&id)?;
            if let Ok(mut guard) = commands.0.session.lock() {
                guard.take();
            }
            return Ok(DecisionResult {
                imported: false,
                title: None,
            });
        }
        let library = app.state::<Mutex<Library>>();
        let mut title = None;
        let accepted = commands.0.transfer.accept(&id, |bytes| {
            let (entry_id, saved_title) = store_lan_score(&library, &bytes)?;
            title = Some(saved_title);
            Ok(entry_id)
        });
        if let Ok(mut guard) = commands.0.session.lock()
            && !commands
                .0
                .transfer
                .status()
                .is_ok_and(|status| active_phase(status.phase))
        {
            guard.take();
        }
        accepted?;
        Ok(DecisionResult {
            imported: true,
            title,
        })
    })
    .await
    .map_err(|_| "接收未完成。".to_owned())?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn same_subnet_is_required_not_just_private_address() {
        let interface = Interface {
            ip: Ipv4Addr::new(192, 168, 4, 5),
            mask: Ipv4Addr::new(255, 255, 254, 0),
        };
        assert!(mask_valid(interface.mask));
        assert!(on_subnet(interface, Ipv4Addr::new(192, 168, 5, 9)));
        assert!(!on_subnet(interface, Ipv4Addr::new(192, 168, 6, 9)));
        assert!(!on_subnet(interface, Ipv4Addr::new(100, 64, 0, 2)));
        assert!(!mask_valid(Ipv4Addr::UNSPECIFIED));
    }

    #[test]
    fn import_keeps_same_named_song_and_refuses_non_score() {
        let base = std::env::temp_dir().join(format!(
            "stringnote-lan-import-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        std::fs::create_dir(&base).unwrap();
        {
            let library = Mutex::new(Library::open(&base).unwrap());
            let bytes = br#"{"Title":"Same name","Lines":[]}"#;
            let first = store_lan_score(&library, bytes).unwrap();
            let second = store_lan_score(&library, bytes).unwrap();
            assert_eq!(first.1, second.1);
            assert_ne!(first.0, second.0);
            assert!(store_lan_score(&library, br#"{"Other":1}"#).is_err());
            let library = library.lock().unwrap();
            assert_eq!(library.song_count().unwrap(), 2);
            assert!(library.load(&first.0).unwrap().audio_path.is_none());
        }
        // Keep this test self-cleaning without issuing shell-side recursive deletes.
        std::fs::remove_dir_all(base).unwrap();
    }
}
