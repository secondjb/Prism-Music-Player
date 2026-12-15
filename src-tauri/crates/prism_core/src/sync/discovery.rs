use mdns_sd::{DaemonStatus, ServiceDaemon, ServiceEvent, ServiceInfo};
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use std::net::{IpAddr, Ipv4Addr, SocketAddr};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use tokio::net::{TcpStream, UdpSocket};

pub const UDP_DISCOVERY_PORT: u16 = 45872;
pub const UDP_DISCOVERY_MAGIC: &str = "prism-discover-v1";

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct UdpDiscoveryPacket {
    pub magic: String,
    #[serde(rename = "deviceId")]
    pub device_id: String,
    #[serde(rename = "deviceName")]
    pub device_name: String,
    #[serde(rename = "wsPort", default)]
    pub ws_port: u16,
    #[serde(default = "default_desktop_platform")]
    pub platform: String,
    #[serde(rename = "isResponse", default, skip_serializing_if = "Option::is_none")]
    pub is_response: Option<bool>,
}

fn default_desktop_platform() -> String {
    "desktop".to_string()
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DiscoveredPeer {
    #[serde(rename = "deviceId")]
    pub device_id: String,
    #[serde(rename = "deviceName")]
    pub device_name: String,
    pub host: String,
    pub port: u16,
    pub platform: String,
    #[serde(rename = "discoverySource")]
    pub discovery_source: String,
    #[serde(rename = "lastSeenMs")]
    pub last_seen_ms: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ResolvedPeerEndpoint {
    pub host: String,
    pub port: u16,
    #[serde(rename = "deviceId")]
    pub device_id: String,
    #[serde(rename = "deviceName")]
    pub device_name: String,
    pub source: String,
}

pub fn now_unix_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

pub fn get_sync_config_dir() -> Option<PathBuf> {
    if let Ok(app_data) = std::env::var("APPDATA") {
        let dir = PathBuf::from(app_data).join("com.prism.musicplayer");
        let _ = std::fs::create_dir_all(&dir);
        return Some(dir);
    }
    None
}

/// Generates a random RFC 4122 UUID v4 string without requiring an external uuid crate.
pub fn generate_uuid_v4() -> String {
    use rand::RngCore;
    let mut bytes = [0u8; 16];
    rand::thread_rng().fill_bytes(&mut bytes);
    bytes[6] = (bytes[6] & 0x0f) | 0x40;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    format!(
        "{:02x}{:02x}{:02x}{:02x}-{:02x}{:02x}-{:02x}{:02x}-{:02x}{:02x}-{:02x}{:02x}{:02x}{:02x}{:02x}{:02x}",
        bytes[0],
        bytes[1],
        bytes[2],
        bytes[3],
        bytes[4],
        bytes[5],
        bytes[6],
        bytes[7],
        bytes[8],
        bytes[9],
        bytes[10],
        bytes[11],
        bytes[12],
        bytes[13],
        bytes[14],
        bytes[15]
    )
}

pub fn is_valid_uuid_like(s: &str) -> bool {
    if s.len() != 36 {
        return false;
    }
    for (idx, ch) in s.chars().enumerate() {
        let is_hyphen_pos = matches!(idx, 8 | 13 | 18 | 23);
        if is_hyphen_pos {
            if ch != '-' {
                return false;
            }
        } else if !ch.is_ascii_hexdigit() {
            return false;
        }
    }
    true
}

pub fn get_or_create_persistent_device_id_at(path: &Path) -> String {
    if let Ok(existing) = std::fs::read_to_string(path) {
        let trimmed = existing.trim();
        if is_valid_uuid_like(trimmed) {
            return trimmed.to_string();
        }
    }
    let id = generate_uuid_v4();
    if let Some(parent) = path.parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    let _ = std::fs::write(path, &id);
    id
}

pub fn get_or_create_persistent_device_id() -> String {
    if let Some(dir) = get_sync_config_dir() {
        return get_or_create_persistent_device_id_at(&dir.join("p2p_device_id.txt"));
    }
    generate_uuid_v4()
}

pub fn load_persistent_stats_only_at(path: &Path) -> bool {
    std::fs::read_to_string(path)
        .map(|s| s.trim().eq_ignore_ascii_case("true"))
        .unwrap_or(false)
}

pub fn save_persistent_stats_only_at(path: &Path, enabled: bool) {
    if let Some(parent) = path.parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    let _ = std::fs::write(path, if enabled { "true" } else { "false" });
}

fn is_virtual_or_excluded_interface(if_name: &str) -> bool {
    let lower = if_name.to_lowercase();
    const VIRTUAL_PATTERNS: &[&str] = &[
        "vethernet",
        "wsl",
        "hyper-v",
        "vmware",
        "virtualbox",
        "vbox",
        "tailscale",
        "zerotier",
        "wireguard",
        "wintun",
        "tap",
        "tun",
        "vpn",
        "docker",
        "br-",
        "loopback",
        "npcap",
        "bluetooth",
    ];
    VIRTUAL_PATTERNS.iter().any(|pat| lower.contains(pat))
}

fn is_rfc1918_lan_v4(ip: Ipv4Addr) -> bool {
    let [a, b, _, _] = ip.octets();
    a == 192 && b == 168 || a == 10 || (a == 172 && (16..=31).contains(&b))
}

fn is_cgnat_v4(ip: Ipv4Addr) -> bool {
    let [a, b, _, _] = ip.octets();
    a == 100 && (64..=127).contains(&b)
}

fn score_lan_interface(if_name: &str, ip: Ipv4Addr) -> i32 {
    let lower = if_name.to_lowercase();
    let mut score = 0;
    if is_virtual_or_excluded_interface(&lower) {
        score -= 1000;
    } else {
        score += 500;
    }
    if is_cgnat_v4(ip) {
        score -= 400;
    }
    let [a, b, _, _] = ip.octets();
    if a == 192 && b == 168 {
        score += 220;
    } else if a == 10 || (a == 172 && (16..=31).contains(&b)) {
        score += 170;
    }
    if lower.contains("wi-fi") || lower.contains("wifi") || lower.contains("wlan") {
        score += 120;
    } else if lower.contains("ethernet") || lower.starts_with("eth") || lower.starts_with("en") {
        score += 100;
    }
    score
}

/// Scores active IPv4 interfaces and selects physical LAN candidates over virtual/VPN adapters.
pub fn select_lan_ipv4_candidates(interfaces: &[(String, IpAddr)]) -> (Option<String>, Vec<Ipv4Addr>) {
    let mut scored_physical: Vec<(i32, Ipv4Addr)> = Vec::new();
    let mut scored_fallback: Vec<(i32, Ipv4Addr)> = Vec::new();

    for (name, addr) in interfaces {
        let IpAddr::V4(v4) = *addr else {
            continue;
        };
        if v4.is_loopback()
            || v4.is_link_local()
            || v4.is_unspecified()
            || v4.is_multicast()
            || v4.is_broadcast()
        {
            continue;
        }
        let score = score_lan_interface(name, v4);
        if !is_virtual_or_excluded_interface(name) && !is_cgnat_v4(v4) {
            scored_physical.push((score, v4));
        } else {
            scored_fallback.push((score, v4));
        }
    }

    scored_physical.sort_by(|a, b| b.0.cmp(&a.0));
    scored_fallback.sort_by(|a, b| b.0.cmp(&a.0));

    let chosen = if !scored_physical.is_empty() {
        scored_physical
    } else {
        scored_fallback
    };

    let mut deduped = Vec::new();
    for (_, ip) in chosen {
        if !deduped.contains(&ip) {
            deduped.push(ip);
        }
    }

    let best = deduped.first().map(|ip| ip.to_string());
    (best, deduped)
}

pub fn detect_lan_ipv4_and_all() -> (String, Vec<Ipv4Addr>) {
    if let Ok(ifas) = local_ip_address::list_afinet_netifas() {
        let (best, all) = select_lan_ipv4_candidates(&ifas);
        if let Some(best_ip) = best {
            return (best_ip, all);
        }
    }
    if let Ok(IpAddr::V4(v4)) = local_ip_address::local_ip() {
        if !v4.is_loopback() && !v4.is_link_local() {
            return (v4.to_string(), vec![v4]);
        }
    }
    ("127.0.0.1".to_string(), Vec::new())
}

pub fn broadcast_targets_for_ips(ips: &[Ipv4Addr], port: u16) -> Vec<SocketAddr> {
    let mut seen = HashSet::new();
    let mut targets = Vec::new();
    for ip in ips {
        let [a, b, c, _] = ip.octets();
        let directed = SocketAddr::from((Ipv4Addr::new(a, b, c, 255), port));
        if seen.insert(directed) {
            targets.push(directed);
        }
    }
    let global = SocketAddr::from((Ipv4Addr::BROADCAST, port));
    if seen.insert(global) {
        targets.push(global);
    }
    targets
}

pub fn sanitize_mdns_host_label(raw: &str) -> String {
    let sanitized: String = raw
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() || c == '-' { c } else { '-' })
        .collect();
    let trimmed = sanitized.trim_matches('-');
    if trimmed.is_empty() {
        "PrismDesktop".to_string()
    } else {
        trimmed.to_string()
    }
}

/// Builds an mDNS ServiceInfo with automatic IP tracking and stable deviceId TXT metadata.
/// Pairing secrets are NEVER included in mDNS TXT records.
pub fn build_mdns_service_info(
    service_type: &str,
    instance_name: &str,
    host_name: &str,
    ip: Ipv4Addr,
    port: u16,
    device_id: &str,
    device_name: &str,
) -> mdns_sd::Result<ServiceInfo> {
    let mut properties = HashMap::new();
    properties.insert("deviceId".to_string(), device_id.to_string());
    properties.insert("deviceName".to_string(), device_name.to_string());
    properties.insert("port".to_string(), port.to_string());
    properties.insert("platform".to_string(), "desktop".to_string());
    properties.insert("version".to_string(), "1.0.0".to_string());
    properties.insert("name".to_string(), device_name.to_string());

    let info = ServiceInfo::new(
        service_type,
        instance_name,
        host_name,
        IpAddr::V4(ip),
        port,
        properties,
    )?
    .enable_addr_auto();

    Ok(info)
}

pub fn is_mdns_daemon_healthy(daemon: &ServiceDaemon) -> bool {
    match daemon.status() {
        Ok(rx) => matches!(
            rx.recv_timeout(Duration::from_millis(400)),
            Ok(DaemonStatus::Running)
        ),
        Err(_) => false,
    }
}

pub async fn run_udp_discovery_loop(sock: Arc<UdpSocket>, sync_state: Arc<super::SyncState>) {
    let mut buf = [0u8; 4096];
    loop {
        let Ok((len, src_addr)) = sock.recv_from(&mut buf).await else {
            tokio::time::sleep(Duration::from_millis(50)).await;
            continue;
        };
        let Ok(packet) = serde_json::from_slice::<UdpDiscoveryPacket>(&buf[..len]) else {
            continue;
        };
        if packet.magic != UDP_DISCOVERY_MAGIC || packet.device_id == sync_state.device_id {
            continue;
        }

        if packet.ws_port > 0 && !packet.device_id.is_empty() {
            sync_state.record_discovered_peer(DiscoveredPeer {
                device_id: packet.device_id.clone(),
                device_name: if packet.device_name.is_empty() {
                    "Prism Peer".to_string()
                } else {
                    packet.device_name.clone()
                },
                host: src_addr.ip().to_string(),
                port: packet.ws_port,
                platform: packet.platform.clone(),
                discovery_source: "udp".to_string(),
                last_seen_ms: now_unix_ms(),
            });
        }

        // Only respond to probes/announcements that aren't already responses (prevents echo loops).
        if !packet.is_response.unwrap_or(false) {
            let reply = UdpDiscoveryPacket {
                magic: UDP_DISCOVERY_MAGIC.to_string(),
                device_id: sync_state.device_id.clone(),
                device_name: sync_state.device_name.clone(),
                ws_port: sync_state.port,
                platform: "desktop".to_string(),
                is_response: Some(true),
            };
            if let Ok(bytes) = serde_json::to_vec(&reply) {
                let _ = sock.send_to(&bytes, src_addr).await;
            }
        }
    }
}

pub async fn bind_udp_discovery_with_retry(port: u16) -> Option<Arc<UdpSocket>> {
    let bind_addr = SocketAddr::from(([0, 0, 0, 0], port));
    for attempt in 0..5 {
        match UdpSocket::bind(bind_addr).await {
            Ok(sock) => {
                if let Err(e) = sock.set_broadcast(true) {
                    eprintln!("[UDP Discovery] Could not enable SO_BROADCAST: {}", e);
                }
                eprintln!("[UDP Discovery] Listening for LAN probes on 0.0.0.0:{}", port);
                return Some(Arc::new(sock));
            }
            Err(e) => {
                eprintln!(
                    "[UDP Discovery] Attempt {} to bind UDP port {} failed: {}",
                    attempt + 1,
                    port,
                    e
                );
                tokio::time::sleep(Duration::from_secs(2)).await;
            }
        }
    }
    None
}

async fn scan_udp_peers(
    own_device_id: &str,
    own_device_name: &str,
    own_ws_port: u16,
    udp_port: u16,
    timeout_ms: u64,
) -> Vec<DiscoveredPeer> {
    let Ok(sock) = UdpSocket::bind("0.0.0.0:0").await else {
        return Vec::new();
    };
    let _ = sock.set_broadcast(true);

    let (_, lan_ips) = detect_lan_ipv4_and_all();
    let targets = broadcast_targets_for_ips(&lan_ips, udp_port);
    let probe = UdpDiscoveryPacket {
        magic: UDP_DISCOVERY_MAGIC.to_string(),
        device_id: own_device_id.to_string(),
        device_name: own_device_name.to_string(),
        ws_port: own_ws_port,
        platform: "desktop".to_string(),
        is_response: Some(false),
    };
    let Ok(payload) = serde_json::to_vec(&probe) else {
        return Vec::new();
    };

    for target in &targets {
        let _ = sock.send_to(&payload, target).await;
    }

    let deadline = tokio::time::Instant::now() + Duration::from_millis(timeout_ms);
    let mut second_burst_sent = false;
    let mut results: HashMap<String, DiscoveredPeer> = HashMap::new();
    let mut buf = [0u8; 4096];

    loop {
        let now = tokio::time::Instant::now();
        if now >= deadline {
            break;
        }
        if !second_burst_sent && deadline.saturating_duration_since(now) <= Duration::from_millis(timeout_ms / 2) {
            second_burst_sent = true;
            for target in &targets {
                let _ = sock.send_to(&payload, target).await;
            }
        }

        let remaining = deadline.saturating_duration_since(now).min(Duration::from_millis(250));
        match tokio::time::timeout(remaining, sock.recv_from(&mut buf)).await {
            Ok(Ok((len, src_addr))) => {
                if let Ok(pkt) = serde_json::from_slice::<UdpDiscoveryPacket>(&buf[..len]) {
                    if pkt.magic == UDP_DISCOVERY_MAGIC
                        && pkt.device_id != own_device_id
                        && pkt.ws_port > 0
                    {
                        results.insert(
                            pkt.device_id.clone(),
                            DiscoveredPeer {
                                device_id: pkt.device_id,
                                device_name: if pkt.device_name.is_empty() {
                                    format!("Prism ({})", src_addr.ip())
                                } else {
                                    pkt.device_name
                                },
                                host: src_addr.ip().to_string(),
                                port: pkt.ws_port,
                                platform: pkt.platform,
                                discovery_source: "udp".to_string(),
                                last_seen_ms: now_unix_ms(),
                            },
                        );
                    }
                }
            }
            _ => {}
        }
    }

    results.into_values().collect()
}

fn pick_best_service_ipv4(info: &ServiceInfo) -> Option<Ipv4Addr> {
    let addrs: Vec<(String, IpAddr)> = info
        .get_addresses_v4()
        .into_iter()
        .map(|ip| ("mdns".to_string(), IpAddr::V4(*ip)))
        .collect();
    let (_, candidates) = select_lan_ipv4_candidates(&addrs);
    candidates
        .into_iter()
        .max_by_key(|ip| i32::from(is_rfc1918_lan_v4(*ip)))
}

fn scan_mdns_peers_blocking(
    existing_daemon: Option<ServiceDaemon>,
    own_device_id: &str,
    timeout_ms: u64,
) -> Vec<DiscoveredPeer> {
    let (daemon, owns_daemon) = match existing_daemon {
        Some(d) => (d, false),
        None => match ServiceDaemon::new() {
            Ok(d) => (d, true),
            Err(_) => return Vec::new(),
        },
    };

    let rx_primary = daemon.browse("_prism._tcp.local.").ok();
    let rx_secondary = daemon.browse("_prism-sync._tcp.local.").ok();

    let deadline = std::time::Instant::now() + Duration::from_millis(timeout_ms);
    let mut found: HashMap<String, DiscoveredPeer> = HashMap::new();

    let mut handle_event = |ev: ServiceEvent| {
        if let ServiceEvent::ServiceResolved(info) = ev {
            let dev_id = info
                .get_property_val_str("deviceId")
                .map(str::to_string)
                .unwrap_or_else(|| format!("mdns:{}", info.get_fullname()));
            if dev_id == own_device_id {
                return;
            }
            let Some(best_ip) = pick_best_service_ipv4(&info) else {
                return;
            };
            let port = info
                .get_property_val_str("port")
                .and_then(|p| p.parse::<u16>().ok())
                .filter(|&p| p > 0)
                .unwrap_or_else(|| info.get_port());
            if port == 0 {
                return;
            }
            let dev_name = info
                .get_property_val_str("deviceName")
                .or_else(|| info.get_property_val_str("name"))
                .map(str::to_string)
                .unwrap_or_else(|| {
                    info.get_fullname()
                        .split('.')
                        .next()
                        .unwrap_or("Prism Peer")
                        .to_string()
                });
            let platform = info
                .get_property_val_str("platform")
                .unwrap_or("unknown")
                .to_string();

            found.insert(
                dev_id.clone(),
                DiscoveredPeer {
                    device_id: dev_id,
                    device_name: dev_name,
                    host: best_ip.to_string(),
                    port,
                    platform,
                    discovery_source: "mdns".to_string(),
                    last_seen_ms: now_unix_ms(),
                },
            );
        }
    };

    while std::time::Instant::now() < deadline {
        let mut progressed = false;
        if let Some(ref rx) = rx_primary {
            while let Ok(ev) = rx.try_recv() {
                handle_event(ev);
                progressed = true;
            }
        }
        if let Some(ref rx) = rx_secondary {
            while let Ok(ev) = rx.try_recv() {
                handle_event(ev);
                progressed = true;
            }
        }
        if !progressed {
            std::thread::sleep(Duration::from_millis(40));
        }
    }

    let _ = daemon.stop_browse("_prism._tcp.local.");
    let _ = daemon.stop_browse("_prism-sync._tcp.local.");
    if owns_daemon {
        let _ = daemon.shutdown();
    }

    found.into_values().collect()
}

pub async fn discover_p2p_peers(sync_state: &super::SyncState, timeout_ms: u64) -> Vec<DiscoveredPeer> {
    let daemon_opt = sync_state.mdns_daemon.read().clone();
    let own_id = sync_state.device_id.clone();
    let own_name = sync_state.device_name.clone();
    let own_port = sync_state.port;

    let mdns_id = own_id.clone();
    let mdns_fut = tokio::task::spawn_blocking(move || {
        scan_mdns_peers_blocking(daemon_opt, &mdns_id, timeout_ms)
    });
    let udp_fut = scan_udp_peers(&own_id, &own_name, own_port, UDP_DISCOVERY_PORT, timeout_ms);

    let (mdns_res, udp_peers) = tokio::join!(mdns_fut, udp_fut);
    let mdns_peers = mdns_res.unwrap_or_default();

    let mut merged: HashMap<String, DiscoveredPeer> = HashMap::new();
    for cached in sync_state.recent_discovered_peers(Duration::from_secs(60)) {
        if cached.device_id != sync_state.device_id {
            merged.insert(cached.device_id.clone(), cached);
        }
    }

    let mut insert_or_merge = |peer: DiscoveredPeer| {
        if peer.device_id == sync_state.device_id {
            return;
        }
        sync_state.record_discovered_peer(peer.clone());
        match merged.get_mut(&peer.device_id) {
            Some(existing) => {
                existing.host = peer.host;
                existing.port = peer.port;
                existing.device_name = peer.device_name;
                existing.platform = peer.platform;
                existing.last_seen_ms = existing.last_seen_ms.max(peer.last_seen_ms);
                if !existing.discovery_source.contains(&peer.discovery_source) {
                    existing.discovery_source = format!("{}+{}", existing.discovery_source, peer.discovery_source);
                }
            }
            None => {
                merged.insert(peer.device_id.clone(), peer);
            }
        }
    };

    for p in mdns_peers {
        insert_or_merge(p);
    }
    for p in udp_peers {
        insert_or_merge(p);
    }

    let mut list: Vec<DiscoveredPeer> = merged.into_values().collect();
    list.sort_by(|a, b| a.device_name.to_lowercase().cmp(&b.device_name.to_lowercase()));
    list
}

async fn is_tcp_reachable(host: &str, port: u16, timeout_ms: u64) -> bool {
    if host.trim().is_empty() || port == 0 {
        return false;
    }
    tokio::time::timeout(
        Duration::from_millis(timeout_ms),
        TcpStream::connect((host, port)),
    )
    .await
    .map(|r| r.is_ok())
    .unwrap_or(false)
}

fn names_match_loosely(a: &str, b: &str) -> bool {
    let norm = |s: &str| -> String {
        s.to_lowercase()
            .replace("prism-windows-", "")
            .replace("prism desktop", "")
            .chars()
            .filter(|c| c.is_ascii_alphanumeric())
            .collect()
    };
    let na = norm(a);
    let nb = norm(b);
    !na.is_empty() && !nb.is_empty() && (na == nb || na.contains(&nb) || nb.contains(&na))
}

/// Resolves a paired peer's current endpoint, re-discovering via mDNS + UDP if its cached IP changed.
pub async fn resolve_peer_endpoint(
    sync_state: &super::SyncState,
    device_id: Option<&str>,
    fallback_host: &str,
    fallback_port: u16,
    device_name: Option<&str>,
) -> Option<ResolvedPeerEndpoint> {
    let target_id = device_id.map(str::trim).filter(|s| !s.is_empty());

    // 1. Discover first when device_id is known if cached host is unreachable (fast TCP probe first)
    if is_tcp_reachable(fallback_host, fallback_port, 600).await {
        return Some(ResolvedPeerEndpoint {
            host: fallback_host.to_string(),
            port: fallback_port,
            device_id: target_id.unwrap_or("").to_string(),
            device_name: device_name.unwrap_or("Prism Host").to_string(),
            source: "cached".to_string(),
        });
    }

    // 2. Re-resolve via mDNS + UDP discovery (handles DHCP IP changes / sleep-wake)
    let peers = discover_p2p_peers(sync_state, 1400).await;
    if let Some(id) = target_id {
        if let Some(matched) = peers.iter().find(|p| p.device_id == id) {
            if is_tcp_reachable(&matched.host, matched.port, 800).await {
                return Some(ResolvedPeerEndpoint {
                    host: matched.host.clone(),
                    port: matched.port,
                    device_id: matched.device_id.clone(),
                    device_name: matched.device_name.clone(),
                    source: matched.discovery_source.clone(),
                });
            }
        }
    }

    if let Some(name) = device_name {
        if let Some(matched) = peers.iter().find(|p| names_match_loosely(&p.device_name, name)) {
            if is_tcp_reachable(&matched.host, matched.port, 800).await {
                return Some(ResolvedPeerEndpoint {
                    host: matched.host.clone(),
                    port: matched.port,
                    device_id: matched.device_id.clone(),
                    device_name: matched.device_name.clone(),
                    source: matched.discovery_source.clone(),
                });
            }
        }
    }

    None
}
