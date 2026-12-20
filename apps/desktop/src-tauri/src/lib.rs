mod bt;
mod capture;
mod nowplaying;
mod output;

use serde::Serialize;
use std::net::SocketAddr;
use std::sync::Arc;
use std::time::Duration;
use swarm_relay::{
    lan_ipv4s, start, AssetProvider, Discovery, InMemoryDiscovery, LanRoom, MdnsDiscovery,
    RelayConfig, RelayHandle,
};
use tauri::async_runtime::Mutex;
use tauri::{AppHandle, Emitter, Manager, RunEvent, State};

/// Smoke command: proves the Rust core is linked into the shell.
#[tauri::command]
fn core_version() -> &'static str {
    swarm_core::VERSION
}

/// Serves the web bundle embedded in the app to phones on the LAN.
struct TauriAssets<R: tauri::Runtime>(tauri::AssetResolver<R>);

impl<R: tauri::Runtime> AssetProvider for TauriAssets<R> {
    fn get(&self, path: &str) -> Option<(String, Vec<u8>)> {
        // In `tauri dev` the resolver joins the path onto the dist directory
        // without normalising it, so `..` would read files outside the bundle.
        let in_bundle = std::path::Path::new(path)
            .components()
            .all(|c| matches!(c, std::path::Component::Normal(_)));
        if !in_bundle {
            return None;
        }
        self.0.get(path.to_string()).map(|a| (a.mime_type, a.bytes))
    }
}

pub(crate) struct Lan {
    pub(crate) relay: Mutex<Option<RelayHandle>>,
    pub(crate) discovery: Arc<dyn Discovery>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct RelayInfo {
    /// `https://<lan-ip>:<port>`: what phones scan. Self-signed cert.
    origin: String,
    /// `http://127.0.0.1:<port>`: the host's own webview signals here.
    host_origin: String,
}

#[derive(Serialize, PartialEq, Clone)]
pub(crate) struct LanRoomDto {
    name: String,
    code: String,
    host: String,
    port: u16,
}

fn info_for(h: &RelayHandle) -> Option<RelayInfo> {
    let lan: SocketAddr = h.addr();
    let lb = h.loopback_addr()?;
    Some(RelayInfo {
        origin: format!("https://{lan}"),
        host_origin: format!("http://{lb}"),
    })
}

/// Starts (or reuses) the embedded relay on the first private LAN address.
/// Idempotent. A relay that stopped because its room dropped is replaced.
#[tauri::command]
async fn lan_relay_start(app: AppHandle, lan: State<'_, Lan>) -> Result<RelayInfo, String> {
    let mut slot = lan.relay.lock().await;
    if let Some(h) = slot.as_ref().filter(|h| h.is_running()) {
        return info_for(h).ok_or_else(|| "relay has no loopback listener".to_string());
    }
    let ips = lan_ipv4s();
    let ip = *ips
        .first()
        .ok_or("No local network found. Connect to Wi-Fi or turn on a hotspot.")?;
    let cfg = RelayConfig {
        bind: SocketAddr::new(ip, 0),
        tls: true,
        local_only: true,
        host_loopback: true,
        lan_ips: ips,
        ..RelayConfig::default()
    };
    let assets = Arc::new(TauriAssets(app.asset_resolver()));
    let handle = start(cfg, assets, lan.discovery.clone())
        .await
        .map_err(|e| e.to_string())?;
    let info = info_for(&handle).ok_or_else(|| "relay has no loopback listener".to_string())?;
    *slot = Some(handle);
    Ok(info)
}

#[tauri::command]
async fn lan_relay_stop(lan: State<'_, Lan>) -> Result<(), String> {
    if let Some(h) = lan.relay.lock().await.take() {
        h.stop().await;
    }
    Ok(())
}

#[tauri::command]
async fn lan_relay_status(lan: State<'_, Lan>) -> Result<Option<RelayInfo>, String> {
    let slot = lan.relay.lock().await;
    Ok(slot.as_ref().filter(|h| h.is_running()).and_then(info_for))
}

#[tauri::command]
fn lan_rooms(lan: State<'_, Lan>) -> Vec<LanRoomDto> {
    rooms_dto(&*lan.discovery)
}

pub(crate) fn rooms_dto(d: &dyn Discovery) -> Vec<LanRoomDto> {
    d.rooms()
        .into_iter()
        .map(
            |LanRoom {
                 name,
                 code,
                 host,
                 port,
             }| LanRoomDto {
                name,
                code,
                host,
                port,
            },
        )
        .collect()
}

pub fn run() {
    // mDNS needs multicast. Without it (locked-down network) the app still
    // hosts; it just cannot discover other desktops.
    let discovery: Arc<dyn Discovery> = match MdnsDiscovery::new() {
        Ok(d) => Arc::new(d),
        Err(e) => {
            eprintln!("[lan] mDNS unavailable ({e}); discovery disabled");
            Arc::new(InMemoryDiscovery::new(Duration::from_secs(10)))
        }
    };

    tauri::Builder::default()
        .manage(capture::CaptureState::default())
        .manage(nowplaying::NowPlayingState::new())
        .manage(output::OutputState::default())
        .manage(bt::BtState::new(swarm_btlink::platform::default_api()))
        .manage(Lan {
            relay: Mutex::new(None),
            discovery: discovery.clone(),
        })
        .setup(move |app| {
            nowplaying::watch(app.handle().clone());
            output::watch(app.handle().clone());
            // Tell the UI when the set of LAN rooms changes.
            let handle = app.handle().clone();
            tauri::async_runtime::spawn(async move {
                let mut last: Vec<LanRoomDto> = vec![];
                loop {
                    tokio_sleep(Duration::from_secs(1)).await;
                    let now = rooms_dto(&*discovery);
                    if now != last {
                        let _ = handle.emit("lan-rooms-changed", &now);
                        bt::emit_nearby(&handle, &*discovery);
                        last = now;
                    }
                }
            });
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            core_version,
            capture::capture_clock,
            capture::capture_supported,
            capture::capture_list_sources,
            capture::capture_start,
            capture::capture_select_source,
            capture::capture_retry,
            capture::capture_stop,
            nowplaying::nowplaying_get,
            nowplaying::nowplaying_set_active,
            nowplaying::nowplaying_control,
            output::output_list_endpoints,
            output::output_start,
            output::output_stop,
            output::output_set_offset,
            output::output_set_mix,
            output::output_play_chirp,
            lan_relay_start,
            lan_relay_stop,
            lan_relay_status,
            lan_rooms,
            bt::bt_link_start,
            bt::bt_backend_supported,
            bt::bt_link_stop,
            bt::nearby_scan_start,
            bt::nearby_scan_stop,
            bt::nearby_lan_rooms
        ])
        .build(tauri::generate_context!())
        .expect("error while building Swarm desktop")
        .run(|app, event| {
            // Quitting the app closes the output streams, stops the relay and frees its ports.
            if let RunEvent::Exit = event {
                output::stop_all(app);
                let lan = app.state::<Lan>();
                tauri::async_runtime::block_on(async {
                    if let Some(h) = lan.relay.lock().await.take() {
                        h.stop().await;
                    }
                });
            }
        });
}

async fn tokio_sleep(d: Duration) {
    tauri::async_runtime::spawn_blocking(move || std::thread::sleep(d))
        .await
        .ok();
}
