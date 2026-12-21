//! Short-lived DNS-SD rendezvous. Discovery records are hints, not peer credentials.
use mdns_sd::{
    IfKind, IfPredicate, RecvTimeoutError, ResolvedService, ScopedIp, ScopedIpV4, ServiceDaemon,
    ServiceEvent, ServiceInfo,
};
use serde::Serialize;
use std::{
    collections::BTreeMap,
    net::{IpAddr, Ipv4Addr, SocketAddrV4},
    sync::Mutex,
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};

const SERVICE: &str = "_stringnote._tcp.local.";
const VERSION: &str = "1";
const SCAN_TIME: Duration = Duration::from_millis(1_400);
const SHUTDOWN_WAIT: Duration = Duration::from_millis(200);
const MAX_DEVICES: usize = 24;
const MAX_EVENTS: usize = 256;
static DISCOVERING: Mutex<()> = Mutex::new(());

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NearbyDevice {
    pub device_id: String,
    pub label: String,
}

struct ScopedDaemon(ServiceDaemon);

impl ScopedDaemon {
    fn start() -> Result<Self, String> {
        ServiceDaemon::new().map(Self).map_err(discovery_error)
    }
}

impl Drop for ScopedDaemon {
    fn drop(&mut self) {
        // mdns-sd sends TTL=0 goodbye records for its services during shutdown.
        // Bound the wait even if Wi-Fi was lost while this session was active.
        if let Ok(status) = self.0.shutdown() {
            let _ = status.recv_timeout(SHUTDOWN_WAIT);
        }
    }
}

/// Keep this handle only while the corresponding local receive session is active.
pub struct Advertisement {
    _daemon: ScopedDaemon,
}

impl Advertisement {
    pub fn renew_nearby(
        &mut self,
        device_id: &str,
        endpoint: SocketAddrV4,
        fingerprint: [u8; 32],
        device_name: Option<&str>,
    ) -> Result<(), String> {
        let info =
            nearby_service_info(device_id, endpoint, fingerprint, unix_seconds()?, device_name)?;
        self._daemon.0.register(info).map_err(discovery_error)
    }
}

fn discovery_error(error: mdns_sd::Error) -> String {
    format!("附近设备发现不可用：{error}")
}

fn valid_id(id: &str) -> bool {
    id.len() == 16 && id.bytes().all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte))
}

fn lan_ipv4(ip: Ipv4Addr) -> bool {
    ip.is_private() || ip.is_link_local()
}

fn instance_id<'a>(fullname: &'a str, prefix: &str) -> Option<&'a str> {
    let (instance, service) = fullname.split_once('.')?;
    if !service.eq_ignore_ascii_case(SERVICE) {
        return None;
    }
    instance.strip_prefix(prefix).filter(|id| valid_id(id))
}

fn service_id(fullname: &str) -> Option<&str> {
    instance_id(fullname, "sn-")
}

fn service_info(device_id: &str, endpoint: SocketAddrV4) -> Result<ServiceInfo, String> {
    if !valid_id(device_id) {
        return Err("临时设备标识无效。".into());
    }
    bound_service_info(&format!("sn-{device_id}"), endpoint, &[("v", VERSION)])
}

fn bound_service_info(instance: &str, endpoint: SocketAddrV4, props: &[(&str, &str)]) -> Result<ServiceInfo, String> {
    let ip = *endpoint.ip();
    if !lan_ipv4(ip) || endpoint.port() == 0 {
        return Err("附近接收需要可用的局域网 IPv4 地址和端口。".into());
    }
    let host = format!("{instance}.local.");
    let mut info = ServiceInfo::new(
        SERVICE,
        instance,
        &host,
        IpAddr::V4(ip),
        endpoint.port(),
        props,
    )
    .map_err(discovery_error)?;
    // Never publish the OS hostname or addresses from other interfaces.
    info.set_interfaces(vec![IfKind::Addr(IpAddr::V4(ip))]);
    Ok(info)
}

pub fn publish(device_id: &str, endpoint: SocketAddrV4) -> Result<Advertisement, String> {
    publish_info(service_info(device_id, endpoint)?, endpoint)
}

fn publish_info(info: ServiceInfo, endpoint: SocketAddrV4) -> Result<Advertisement, String> {
    let daemon = ScopedDaemon::start()?;
    daemon.0.disable_interface(IfKind::Predicate(IfPredicate::new(move |interface| {
        interface.ip() != IpAddr::V4(*endpoint.ip())
    }))).map_err(discovery_error)?;
    daemon.0.register(info).map_err(discovery_error)?;
    Ok(Advertisement { _daemon: daemon })
}

fn nearby(service: &ResolvedService) -> Option<NearbyDevice> {
    let id = service_id(service.get_fullname())?;
    if !service.ty_domain.eq_ignore_ascii_case(SERVICE)
        || !service.get_hostname().eq_ignore_ascii_case(&format!("sn-{id}.local."))
        || service.get_property_val_str("v") != Some(VERSION)
        || service.get_properties().len() != 1
        || service.get_port() == 0
        || !service.get_addresses_v4().into_iter().any(lan_ipv4)
    {
        return None;
    }
    Some(NearbyDevice { device_id: id.to_owned(), label: format!("弦笺设备 {}", &id[id.len() - 6..]) })
}

fn collect_event(found: &mut BTreeMap<String, NearbyDevice>, event: ServiceEvent) {
    match event {
        ServiceEvent::ServiceResolved(service) => {
            if let Some(device) = nearby(&service)
                && (found.len() < MAX_DEVICES || found.contains_key(&device.device_id))
            {
                found.insert(device.device_id.clone(), device);
            }
        }
        ServiceEvent::ServiceRemoved(service, name) if service.eq_ignore_ascii_case(SERVICE) => {
            if let Some(id) = service_id(&name) {
                found.remove(id);
            }
        }
        _ => {}
    }
}

/// A one-shot browse on local IPv4 interfaces. Never initiates a peer connection.
pub fn discover() -> Result<Vec<NearbyDevice>, String> {
    browse(collect_event)
}

fn browse<T>(mut collect: impl FnMut(&mut BTreeMap<String, T>, ServiceEvent)) -> Result<Vec<T>, String> {
    let _scan = match DISCOVERING.try_lock() {
        Ok(guard) => guard,
        Err(std::sync::TryLockError::Poisoned(poisoned)) => poisoned.into_inner(),
        Err(std::sync::TryLockError::WouldBlock) => {
            return Err("正在查找附近设备，请稍候。".to_owned());
        }
    };
    let daemon = ScopedDaemon::start()?;
    daemon.0.disable_interface(IfKind::Predicate(IfPredicate::new(|interface| {
        !matches!(interface.ip(), IpAddr::V4(ip) if lan_ipv4(ip))
    }))).map_err(discovery_error)?;

    let events = daemon.0.browse(SERVICE).map_err(discovery_error)?;
    let deadline = Instant::now() + SCAN_TIME;
    let mut found = BTreeMap::new();
    let mut stopped_early = false;
    for _ in 0..MAX_EVENTS {
        let remaining = deadline.saturating_duration_since(Instant::now());
        if remaining.is_zero() {
            break;
        }
        match events.recv_timeout(remaining) {
            Ok(event) => collect(&mut found, event),
            Err(RecvTimeoutError::Timeout) => break,
            Err(RecvTimeoutError::Disconnected) => {
                stopped_early = true;
                break;
            }
        }
    }
    // Release the reader first, so an unread event cannot hold the daemon up.
    drop(events);
    let _ = daemon.0.stop_browse(SERVICE);
    if stopped_early && found.is_empty() {
        return Err("附近设备发现已中断，可使用对方的连接码。".into());
    }
    Ok(found.into_values().collect())
}

// V2 uses a separate instance label, so QR-only and auto-nearby sessions cannot
// replace one another even if they share a certificate-derived ID.
const NEARBY_INSTANCE_PREFIX: &str = "sn2-";
const NEARBY_VERSION: &str = "2";
const NEARBY_MODE: &str = "nearby";
const NEARBY_TTL_SECS: u64 = 75;
const CLOCK_SKEW_SECS: u64 = 30;

/// Nearby display labels are public to this LAN while discovery is on.
/// They are presentation only, never an authenticated identity.
pub fn nearby_device_name(name: &str) -> Option<&str> {
    let name = name.trim();
    (!name.is_empty() && name.len() <= 128 && name.chars().count() <= 32
        && !name.chars().any(|ch| ch.is_control() || matches!(ch,
            '\u{061c}' | '\u{200b}'..='\u{200f}' | '\u{2028}'..='\u{202e}'
            | '\u{2060}'..='\u{206f}' | '\u{feff}'
        )))
        .then_some(name)
}

/// A locally discovered *candidate*. Its fingerprint is not an authenticated
/// peer identity; verify it through the user's pairing/confirmation flow.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DiscoveredPeer {
    pub device_id: String,
    pub label: String,
    #[serde(skip)]
    pub endpoint: SocketAddrV4,
    #[serde(skip)]
    pub fingerprint: [u8; 32],
    /// Absolute Unix timestamp in seconds. Native callers should recheck before dialing.
    #[serde(skip)]
    pub expires_at: u64,
}

impl DiscoveredPeer {
    pub fn is_fresh(&self) -> bool {
        unix_seconds().is_ok_and(|now| valid_expiry(self.expires_at, now))
    }
}

fn unix_seconds() -> Result<u64, String> {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|elapsed| elapsed.as_secs())
        .map_err(|_| "设备时钟无效，请核对系统时间。".into())
}

fn valid_expiry(expires_at: u64, now: u64) -> bool {
    expires_at > now && expires_at - now <= NEARBY_TTL_SECS + CLOCK_SKEW_SECS
}

fn fingerprint_hex(fingerprint: &[u8; 32]) -> String {
    const HEX: &[u8; 16] = b"0123456789abcdef";
    let mut text = String::with_capacity(64);
    for byte in fingerprint {
        text.push(char::from(HEX[usize::from(byte >> 4)]));
        text.push(char::from(HEX[usize::from(byte & 0xf)]));
    }
    text
}

fn parse_fingerprint(text: &str) -> Option<[u8; 32]> {
    fn nibble(ascii: u8) -> Option<u8> {
        match ascii {
            b'0'..=b'9' => Some(ascii - b'0'),
            b'a'..=b'f' => Some(ascii - b'a' + 10),
            _ => None,
        }
    }

    if text.len() != 64 {
        return None;
    }
    let mut fingerprint = [0; 32];
    for (byte, pair) in fingerprint.iter_mut().zip(text.as_bytes().as_chunks::<2>().0) {
        *byte = (nibble(pair[0])? << 4) | nibble(pair[1])?;
    }
    Some(fingerprint)
}

fn nearby_service_info(
    device_id: &str,
    endpoint: SocketAddrV4,
    fingerprint: [u8; 32],
    now: u64,
    device_name: Option<&str>,
) -> Result<ServiceInfo, String> {
    let fingerprint = fingerprint_hex(&fingerprint);
    if !valid_id(device_id) || !fingerprint.starts_with(device_id) {
        return Err("临时设备标识和证书指纹不一致。".into());
    }
    if !nearby_ipv4(*endpoint.ip()) {
        return Err("附近接收需要可用的局域网 IPv4 地址。".into());
    }
    // mdns-sd's public ServiceInfo API doesn't expose custom TTLs. Expire
    // these records at the application layer even when DNS caches retain them.
    let expires_at = now.saturating_add(NEARBY_TTL_SECS).to_string();
    let instance = format!("{NEARBY_INSTANCE_PREFIX}{device_id}");
    let mut props = vec![
        ("v", NEARBY_VERSION),
        ("mode", NEARBY_MODE),
        ("fp", &fingerprint),
        ("exp", &expires_at),
    ];
    if let Some(name) = device_name {
        props.push(("name", nearby_device_name(name).ok_or("设备名称无效。")?));
    }
    bound_service_info(&instance, endpoint, &props)
}

pub fn publish_nearby(
    device_id: &str,
    endpoint: SocketAddrV4,
    fingerprint: [u8; 32],
    device_name: Option<&str>,
) -> Result<Advertisement, String> {
    let info = nearby_service_info(device_id, endpoint, fingerprint, unix_seconds()?, device_name)?;
    publish_info(info, endpoint)
}

// Unlike a QR list, v2 retains an address for the native sender. Require it
// to be on an attached local subnet, and on the interface where mDNS found it.
#[derive(Debug)]
struct NearbySubnet {
    name: String,
    index: Option<u32>,
    network: u32,
    mask: u32,
}

impl NearbySubnet {
    fn new(name: String, index: Option<u32>, ip: Ipv4Addr, mask: Ipv4Addr) -> Option<Self> {
        let mask = u32::from(mask);
        if !nearby_ipv4(ip)
            || !(8..=31).contains(&mask.count_ones())
            || mask.leading_ones() != mask.count_ones()
        {
            return None;
        }
        Some(Self { name, index, network: u32::from(ip) & mask, mask })
    }

    fn permits(&self, peer: &ScopedIpV4) -> bool {
        let ip = *peer.addr();
        let value = u32::from(ip);
        let host_bits = !self.mask;
        let host = value & host_bits;
        nearby_ipv4(ip)
            && (value & self.mask) == self.network
            && (host_bits == 1 || (host != 0 && host != host_bits))
            && peer.interface_ids().iter().any(|scope| {
                (!self.name.is_empty() && self.name == scope.name)
                    || (scope.index != 0 && self.index == Some(scope.index))
            })
    }
}

fn nearby_ipv4(ip: Ipv4Addr) -> bool {
    ip.is_private() || (ip.is_link_local() && !matches!(ip.octets()[2], 0 | 255))
}

fn local_subnets() -> Result<Vec<NearbySubnet>, String> {
    let interfaces = if_addrs::get_if_addrs().map_err(|_| "无法读取本机局域网接口。".to_owned())?;
    Ok(interfaces
        .into_iter()
        .filter_map(|interface| match interface.addr {
            if_addrs::IfAddr::V4(addr) => {
                NearbySubnet::new(interface.name, interface.index, addr.ip, addr.netmask)
            }
            _ => None,
        })
        .collect())
}

fn resolve_nearby(service: &ResolvedService, subnets: &[NearbySubnet], now: u64) -> Option<DiscoveredPeer> {
    let id = instance_id(service.get_fullname(), NEARBY_INSTANCE_PREFIX)?;
    let label = match service.get_properties().len() {
        4 => format!("弦笺设备 {}", &id[id.len() - 6..]),
        5 => nearby_device_name(service.get_property_val_str("name")?)?.to_owned(),
        _ => return None,
    };
    if !service.ty_domain.eq_ignore_ascii_case(SERVICE)
        || !service.get_hostname().eq_ignore_ascii_case(&format!("{NEARBY_INSTANCE_PREFIX}{id}.local."))
        || service.get_property_val_str("v") != Some(NEARBY_VERSION)
        || service.get_property_val_str("mode") != Some(NEARBY_MODE)
        || service.get_port() < 1024
    {
        return None;
    }

    let fingerprint_text = service.get_property_val_str("fp")?;
    if !fingerprint_text.starts_with(id) {
        return None;
    }
    let fingerprint = parse_fingerprint(fingerprint_text)?;
    let expiry_text = service.get_property_val_str("exp")?;
    if expiry_text.len() > 20 || !expiry_text.bytes().all(|byte| byte.is_ascii_digit()) {
        return None;
    }
    let expires_at = expiry_text.parse().ok()?;
    if !valid_expiry(expires_at, now) {
        return None;
    }

    let mut addresses = service.get_addresses().iter();
    let Some(ScopedIp::V4(ip)) = addresses.next() else { return None; };
    if addresses.next().is_some() || !subnets.iter().any(|subnet| subnet.permits(ip)) {
        return None;
    }

    Some(DiscoveredPeer {
        device_id: id.to_owned(),
        label,
        endpoint: SocketAddrV4::new(*ip.addr(), service.get_port()),
        fingerprint,
        expires_at,
    })
}

fn collect_nearby_event(
    found: &mut BTreeMap<String, DiscoveredPeer>,
    event: ServiceEvent,
    subnets: &[NearbySubnet],
    now: u64,
) {
    match event {
        ServiceEvent::ServiceResolved(service) => {
            if let Some(id) = instance_id(service.get_fullname(), NEARBY_INSTANCE_PREFIX) {
                match resolve_nearby(&service, subnets, now) {
                    Some(peer) if found.len() < MAX_DEVICES || found.contains_key(id) => {
                        found.insert(peer.device_id.clone(), peer);
                    }
                    None => { found.remove(id); }
                    _ => {}
                }
            }
        }
        ServiceEvent::ServiceRemoved(service, name) if service.eq_ignore_ascii_case(SERVICE) => {
            if let Some(id) = instance_id(&name, NEARBY_INSTANCE_PREFIX) {
                found.remove(id);
            }
        }
        _ => {}
    }
}

pub fn discover_nearby() -> Result<Vec<DiscoveredPeer>, String> {
    let subnets = local_subnets()?;
    if subnets.is_empty() {
        return Ok(Vec::new());
    }
    let start_seconds = unix_seconds()?;
    let start = Instant::now();
    let mut results = browse(|found, event| {
        collect_nearby_event(found, event, &subnets, start_seconds.saturating_add(start.elapsed().as_secs()));
    })?;
    results.retain(DiscoveredPeer::is_fresh);
    Ok(results)
}

#[cfg(test)]
mod tests {
    use super::*;
    use mdns_sd::{InterfaceId, IntoTxtProperties};

    const ID: &str = "0123456789abcdef";

    const NOW: u64 = 1_798_000_000;
    const FINGERPRINT: [u8; 32] = [
        0x01, 0x23, 0x45, 0x67, 0x89, 0xab, 0xcd, 0xef,
        0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00,
        0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00,
        0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0xff,
    ];

    fn test_subnets() -> [NearbySubnet; 1] {
        [NearbySubnet::new(
            "test-wifi".into(),
            Some(3),
            Ipv4Addr::new(192, 168, 1, 20),
            Ipv4Addr::new(255, 255, 255, 0),
        ).unwrap()]
    }

    fn scoped(address: [u8; 4], interface: &str, index: u32) -> ScopedIp {
        ScopedIp::V4(ScopedIpV4::new(address.into(), InterfaceId { name: interface.into(), index }))
    }

    fn v2_record() -> ResolvedService {
        let mut record = nearby_service_info(ID, "192.168.1.12:42001".parse().unwrap(), FINGERPRINT, NOW, None)
            .unwrap()
            .as_resolved_service();
        record.addresses = [scoped([192, 168, 1, 12], "test-wifi", 3)].into();
        record
    }

    fn resolved() -> ResolvedService {
        service_info(ID, "192.168.1.12:42001".parse().unwrap()).unwrap().as_resolved_service()
    }

    #[test]
    fn advertises_only_the_requested_local_address_and_minimal_txt() {
        let endpoint = "192.168.1.12:42001".parse().unwrap();
        let info = service_info(ID, endpoint).unwrap();
        assert_eq!(info.get_fullname(), format!("sn-{ID}.{SERVICE}"));
        assert_eq!(info.get_hostname(), format!("sn-{ID}.local."));
        assert_eq!(info.get_addresses(), &[IpAddr::V4(*endpoint.ip())].into());
        assert_eq!(info.get_properties().len(), 1);
        assert_eq!(info.get_property_val_str("v"), Some(VERSION));
        assert!(!info.is_addr_auto());
        for endpoint in ["0.0.0.0:42001", "127.0.0.1:42001", "192.168.1.12:0", "203.0.113.10:42001"] {
            assert!(service_info(ID, endpoint.parse().unwrap()).is_err());
        }
        assert!(service_info("private-device-name", endpoint).is_err());
    }

    #[test]
    fn v2_has_separate_records_and_never_serializes_connectivity_metadata() {
        let endpoint = "192.168.1.12:42001".parse().unwrap();
        let record = v2_record();
        assert_eq!(record.get_fullname(), format!("sn2-{ID}.{SERVICE}"));
        assert_eq!(record.get_hostname(), format!("sn2-{ID}.local."));
        assert_eq!(record.get_properties().len(), 4);
        assert_eq!(record.get_property_val_str("fp"), Some(fingerprint_hex(&FINGERPRINT).as_str()));
        assert!(nearby(&record).is_none(), "QR-only discovery must not see auto peers");
        let networks = test_subnets();
        assert!(resolve_nearby(&resolved(), &networks, NOW).is_none(), "auto discovery must not see QR-only peers");
        let peer = resolve_nearby(&record, &networks, NOW).unwrap();
        assert_eq!(peer.endpoint, endpoint);
        assert_eq!(peer.fingerprint, FINGERPRINT);
        assert_eq!(peer.expires_at, NOW + NEARBY_TTL_SECS);
        assert_eq!(serde_json::to_value(peer).unwrap(), serde_json::json!({
            "deviceId": ID, "label": "弦笺设备 abcdef",
        }));
        assert!(nearby_service_info("fedcba9876543210", endpoint, FINGERPRINT, NOW, None).is_err());
        assert!(nearby_service_info(ID, "169.254.255.55:42001".parse().unwrap(), FINGERPRINT, NOW, None).is_err());
    }

    #[test]
    fn v2_named_devices_keep_their_anonymous_host_and_reject_invalid_names() {
        let endpoint = "192.168.1.12:42001".parse().unwrap();
        let named = nearby_service_info(ID, endpoint, FINGERPRINT, NOW, Some("  练琴电脑 🎸  ")).unwrap();
        assert_eq!(named.get_hostname(), format!("sn2-{ID}.local."));
        assert_eq!(named.get_property_val_str("name"), Some("练琴电脑 🎸"));
        let mut record = named.as_resolved_service();
        record.addresses = v2_record().addresses;
        assert_eq!(resolve_nearby(&record, &test_subnets(), NOW).unwrap().label, "练琴电脑 🎸");
        let fp = fingerprint_hex(&FINGERPRINT);
        let exp = (NOW + NEARBY_TTL_SECS).to_string();
        for (key, value) in [("extra", "anything"), ("name", "bad\u{202e}"), ("name", " ")] {
            record.txt_properties = (&[("v", "2"), ("mode", "nearby"), ("fp", fp.as_str()), ("exp", exp.as_str()), (key, value)][..]).into_txt_properties();
            assert!(resolve_nearby(&record, &test_subnets(), NOW).is_none());
        }
        assert!(nearby_device_name(&"a".repeat(33)).is_none());
        assert!(nearby_device_name("练琴\n电脑").is_none());
    }

    #[test]
    fn v2_rejects_expired_fingerprints_and_out_of_scope_network_endpoints() {
        let networks = test_subnets();
        let explicit = fingerprint_hex(&FINGERPRINT);
        let exact = (NOW + NEARBY_TTL_SECS).to_string();
        let distant = (NOW + NEARBY_TTL_SECS + CLOCK_SKEW_SECS + 1).to_string();
        let record = v2_record();
        assert!(resolve_nearby(&record, &networks, NOW + NEARBY_TTL_SECS).is_none());
        for (mode, fp, expiry) in [
            ("manual", explicit.as_str(), exact.as_str()),
            ("nearby", &explicit[1..], exact.as_str()),
            ("nearby", &("f".repeat(64)), exact.as_str()),
            ("nearby", &explicit.to_ascii_uppercase(), exact.as_str()),
            ("nearby", explicit.as_str(), distant.as_str()),
        ] {
            let mut invalid = v2_record();
            invalid.txt_properties = (&[("v", "2"), ("mode", mode), ("fp", fp), ("exp", expiry)][..]).into_txt_properties();
            assert!(resolve_nearby(&invalid, &networks, NOW).is_none());
        }

        for addr in [
            scoped([192, 168, 2, 12], "test-wifi", 3),
            scoped([192, 168, 1, 12], "other-adapter", 7),
            scoped([192, 168, 1, 255], "test-wifi", 3),
            scoped([192, 168, 1, 0], "test-wifi", 3),
            scoped([127, 0, 0, 1], "test-wifi", 3),
        ] {
            let mut invalid = v2_record();
            invalid.addresses = [addr].into();
            assert!(resolve_nearby(&invalid, &networks, NOW).is_none());
        }

        let mut found = BTreeMap::new();
        let name = record.fullname.clone();
        collect_nearby_event(&mut found, ServiceEvent::ServiceResolved(Box::new(record)), &networks, NOW);
        assert_eq!(found.len(), 1);
        collect_nearby_event(&mut found, ServiceEvent::ServiceRemoved(SERVICE.into(), name), &networks, NOW);
        assert!(found.is_empty());
    }

    #[test]
    fn keeps_nearby_rows_anonymous_and_drops_withdrawn_or_invalid_records() {
        let mut found = BTreeMap::new();
        let service = resolved();
        let public = serde_json::to_value(nearby(&service).unwrap()).unwrap();
        assert_eq!(public, serde_json::json!({ "deviceId": ID, "label": "弦笺设备 abcdef" }));
        let name = service.fullname.clone();
        collect_event(&mut found, ServiceEvent::ServiceResolved(Box::new(service)));
        collect_event(&mut found, ServiceEvent::ServiceResolved(Box::new(resolved())));
        assert_eq!(found.len(), 1);
        collect_event(&mut found, ServiceEvent::ServiceRemoved(SERVICE.into(), name));
        assert!(found.is_empty());

        let mut future = resolved();
        future.txt_properties = (&[("v", "2")][..]).into_txt_properties();
        let mut personal = resolved();
        personal.host = "private-pc.local.".into();
        let mut public_ip = resolved();
        public_ip.addresses = [IpAddr::V4(Ipv4Addr::new(203, 0, 113, 10)).into()].into();
        let mut extra_data = resolved();
        extra_data.txt_properties = (&[("v", VERSION), ("title", "not-an-identity")][..]).into_txt_properties();
        for invalid in [future, personal, public_ip, extra_data] {
            assert!(nearby(&invalid).is_none());
        }
    }
}
