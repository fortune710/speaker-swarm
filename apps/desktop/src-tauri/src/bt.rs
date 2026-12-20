//! Tauri commands for the Bluetooth data link (host side) and nearby discovery
//! (viewer side). The logic lives in [`BtState`] so it is tested against the mock
//! Bluetooth API; the commands are thin wrappers.

use crate::LanRoomDto;
use serde::Serialize;
use serde_json::{json, Value};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use swarm_btlink::{
    advert_uuid, AdvertMode, BtHost, BtHostConfig, BtLinkApi, NearbyRoom, NearbyScanner,
};
use swarm_relay::{Discovery, RelayHandle};
use tauri::{AppHandle, Emitter, Manager, State};

#[derive(Serialize, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct BtLinkInfo {
    /// The advertised service UUID (the Bluetooth-mode prefix plus the code hash).
    pub service_uuid: String,
    /// L2CAP PSM published to centrals; 0 = GATT only.
    pub psm: u16,
    pub max_links: usize,
}

pub struct BtState {
    api: Arc<dyn BtLinkApi>,
    host: Mutex<Option<BtHost>>,
    scanner: Mutex<Option<NearbyScanner>>,
    /// Read by capture each frame: produce the 64 kbps stream while a link is hosted.
    low_rate: Arc<AtomicBool>,
    /// One start at a time: overlapping starts used to drop each other's advert.
    starting: Mutex<()>,
    /// Bumped by every stop, so a start that was in flight when a stop came in undoes itself.
    generation: std::sync::atomic::AtomicU64,
}

/// How long a Bluetooth sighting stays listed after the last advertisement.
const SIGHTING_TTL: Duration = Duration::from_secs(10);

impl BtState {
    pub fn new(api: Arc<dyn BtLinkApi>) -> Self {
        Self {
            api,
            host: Mutex::new(None),
            scanner: Mutex::new(None),
            low_rate: Arc::default(),
            starting: Mutex::new(()),
            generation: Default::default(),
        }
    }

    /// Whether this OS has a real Bluetooth backend; false until one is written.
    pub fn backend_supported(&self) -> bool {
        self.api.supported()
    }

    /// The flag capture polls to decide whether to encode the Bluetooth stream.
    pub fn low_rate_flag(&self) -> Arc<AtomicBool> {
        self.low_rate.clone()
    }

    #[cfg_attr(not(test), allow(dead_code))] // read by tests; capture polls the flag itself
    pub fn low_rate_enabled(&self) -> bool {
        self.low_rate.load(Ordering::SeqCst)
    }

    /// Advertise the room over Bluetooth and serve links into the relay. Also turns
    /// the 64 kbps Opus stream on. Must run inside a tokio runtime.
    pub fn start_link(
        &self,
        relay: &RelayHandle,
        code: &str,
        max_links: Option<usize>,
    ) -> Result<BtLinkInfo, String> {
        let _one_at_a_time = self.starting.lock().unwrap();
        // Replace the running host (if any) before advertising again: the OS backend has a
        // single advert, and stopping an old host after the new one started cleared it.
        if let Some(h) = self.host.lock().unwrap().take() {
            h.stop();
        }
        let gen = self.generation.load(Ordering::SeqCst);
        let cfg = BtHostConfig {
            code: code.to_uppercase(),
            mode: AdvertMode::Bluetooth,
            // No L2CAP server backend exists yet: centrals use the GATT fallback.
            psm: 0,
            max_links: max_links.unwrap_or(BtHostConfig::DEFAULT_MAX_LINKS).max(1),
        };
        let info = BtLinkInfo {
            service_uuid: advert_uuid(&cfg.code, cfg.mode),
            psm: cfg.psm,
            max_links: cfg.max_links,
        };
        let (attach_to, stopped) = (relay.clone(), relay.clone());
        let flag = self.low_rate.clone();
        let host = BtHost::start(
            self.api.clone(),
            cfg,
            move |l| attach_to.attach_link(l),
            async move {
                // The advert and the extra stream end with the room.
                stopped.stopped().await;
                flag.store(false, Ordering::SeqCst);
            },
        )
        .map_err(|e| e.to_string())?;
        if self.generation.load(Ordering::SeqCst) != gen {
            // A stop arrived while we were starting: honour it.
            host.stop();
            return Ok(info);
        }
        *self.host.lock().unwrap() = Some(host);
        self.low_rate.store(true, Ordering::SeqCst);
        Ok(info)
    }

    /// Idempotent. Stops advertising and the low-rate stream.
    pub fn stop_link(&self) {
        self.generation.fetch_add(1, Ordering::SeqCst);
        if let Some(h) = self.host.lock().unwrap().take() {
            h.stop();
        }
        self.low_rate.store(false, Ordering::SeqCst);
    }

    #[cfg_attr(not(test), allow(dead_code))]
    pub fn link_running(&self) -> bool {
        self.host
            .lock()
            .unwrap()
            .as_ref()
            .is_some_and(|h| h.is_running())
    }

    pub fn scan_start(&self, on_change: impl Fn() + Send + Sync + 'static) -> Result<(), String> {
        self.scan_stop();
        let s = NearbyScanner::start(self.api.clone(), SIGHTING_TTL, on_change)
            .map_err(|e| e.to_string())?;
        *self.scanner.lock().unwrap() = Some(s);
        Ok(())
    }

    pub fn scan_stop(&self) {
        if let Some(s) = self.scanner.lock().unwrap().take() {
            s.stop();
        }
    }

    pub fn nearby_rooms(&self) -> Vec<NearbyRoom> {
        self.scanner
            .lock()
            .unwrap()
            .as_ref()
            .map(|s| s.rooms())
            .unwrap_or_default()
    }
}

/// The `nearby://changed` event body: LAN rooms (mDNS) and Bluetooth sightings.
pub fn nearby_payload(lan: &[LanRoomDto], bt: &[NearbyRoom]) -> Value {
    json!({
        "lan": lan,
        "bluetooth": bt.iter().map(|r| json!({
            "code": r.code,
            "mode": match r.mode {
                AdvertMode::Cloud => "cloud",
                AdvertMode::Bluetooth => "bluetooth",
            },
            "rssi": r.rssi,
        })).collect::<Vec<_>>(),
    })
}

// ───────────────────────── commands ─────────────────────────

/// Host the current LAN room over Bluetooth too. `code` is the room's code.
#[tauri::command]
pub async fn bt_link_start(
    bt: State<'_, BtState>,
    lan: State<'_, crate::Lan>,
    code: String,
    max_links: Option<usize>,
) -> Result<BtLinkInfo, String> {
    swarm_btlink::trace(&format!("bt_link_start command: code={code}"));
    let relay = lan
        .relay
        .lock()
        .await
        .as_ref()
        .filter(|h| h.is_running())
        .cloned()
        .ok_or_else(|| {
            swarm_btlink::trace("bt_link_start: no running relay");
            "Start the room first: the Bluetooth link serves the running relay."
        })?;
    let r = bt.start_link(&relay, &code, max_links);
    swarm_btlink::trace(&format!(
        "bt_link_start result: {:?}",
        r.as_ref().map(|i| &i.service_uuid)
    ));
    r
}

/// True when this build can host and scan over Bluetooth; the UI keeps the Bluetooth mode off otherwise.
#[tauri::command]
pub fn bt_backend_supported(bt: State<'_, BtState>) -> bool {
    bt.backend_supported()
}

#[tauri::command]
pub fn bt_link_stop(bt: State<'_, BtState>) {
    bt.stop_link();
}

/// Scan for nearby rooms; results arrive as `nearby://changed` events.
#[tauri::command]
pub fn nearby_scan_start(
    app: AppHandle,
    bt: State<'_, BtState>,
    lan: State<'_, crate::Lan>,
) -> Result<(), String> {
    let discovery = lan.discovery.clone();
    let handle = app.clone();
    bt.scan_start(move || emit_nearby(&handle, &*discovery))
}

#[tauri::command]
pub fn nearby_scan_stop(app: AppHandle, bt: State<'_, BtState>, lan: State<'_, crate::Lan>) {
    bt.scan_stop();
    emit_nearby(&app, &*lan.discovery);
}

/// Desktops announcing a room on this network (mDNS), as `lan_rooms` returns.
#[tauri::command]
pub fn nearby_lan_rooms(lan: State<'_, crate::Lan>) -> Vec<LanRoomDto> {
    crate::rooms_dto(&*lan.discovery)
}

/// Push the combined nearby list to the UI.
pub fn emit_nearby(app: &AppHandle, discovery: &dyn Discovery) {
    let bt = app
        .try_state::<BtState>()
        .map(|s| s.nearby_rooms())
        .unwrap_or_default();
    let _ = app.emit(
        "nearby://changed",
        nearby_payload(&crate::rooms_dto(discovery), &bt),
    );
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicUsize, Ordering};
    use std::time::Duration;
    use swarm_btlink::{advert_uuid, AdvertMode, BtError, MockBtLinkApi};
    use swarm_relay::{start, InMemoryDiscovery, RelayConfig, StaticAssets};

    async fn relay() -> RelayHandle {
        start(
            RelayConfig::default(),
            Arc::new(StaticAssets),
            Arc::new(InMemoryDiscovery::new(Duration::from_secs(10))),
        )
        .await
        .unwrap()
    }

    #[test]
    fn a_working_backend_is_reported_as_supported() {
        let st = BtState::new(Arc::new(MockBtLinkApi::new()));
        assert!(st.backend_supported());
    }

    #[test]
    #[cfg(not(target_os = "macos"))]
    fn the_unsupported_backend_is_reported_as_not_supported() {
        let st = BtState::new(swarm_btlink::platform::default_api());
        assert!(!st.backend_supported());
    }

    #[tokio::test]
    async fn start_link_advertises_the_bluetooth_uuid_and_enables_the_low_rate_stream() {
        let api = MockBtLinkApi::new();
        let st = BtState::new(Arc::new(api.clone()));
        let r = relay().await;
        let info = st.start_link(&r, "ABCD", Some(3)).unwrap();
        assert_eq!(
            info.service_uuid,
            advert_uuid("ABCD", AdvertMode::Bluetooth)
        );
        assert_eq!(info.max_links, 3);
        assert_eq!(
            api.advertising(),
            Some((info.service_uuid.clone(), info.psm))
        );
        assert!(st.link_running());
        assert!(st.low_rate_enabled());
        st.stop_link();
        st.stop_link();
        assert_eq!(api.advertising(), None);
        assert!(!st.link_running());
        assert!(!st.low_rate_enabled());
        r.stop().await;
    }

    /// Seen on hardware: React's dev double-mount sends two starts a few ms apart. Each waited on
    /// the radio, then the second replaced the first, and dropping the first stopped the advert
    /// the second had just asked for. The room ran but was never advertised.
    #[tokio::test(flavor = "multi_thread", worker_threads = 4)]
    async fn overlapping_starts_leave_the_room_advertised() {
        let api = MockBtLinkApi::new();
        api.set_start_delay(Duration::from_millis(150));
        let st = Arc::new(BtState::new(Arc::new(api.clone())));
        let r = relay().await;
        let rt = tokio::runtime::Handle::current();
        let calls: Vec<_> = (0..2)
            .map(|_| {
                let (st, r, rt) = (st.clone(), r.clone(), rt.clone());
                std::thread::spawn(move || {
                    let _g = rt.enter();
                    st.start_link(&r, "GU7C", None)
                })
            })
            .collect();
        for c in calls {
            c.join().unwrap().unwrap();
        }
        assert_eq!(
            api.advertising().map(|(u, _)| u),
            Some(advert_uuid("GU7C", AdvertMode::Bluetooth)),
            "the room must still be advertised"
        );
        assert!(st.link_running());
        st.stop_link();
        r.stop().await;
    }

    /// Leaving the room while the radio is still coming up must not leave a link behind.
    #[tokio::test(flavor = "multi_thread", worker_threads = 4)]
    async fn a_stop_during_a_start_wins() {
        let api = MockBtLinkApi::new();
        api.set_start_delay(Duration::from_millis(150));
        let st = Arc::new(BtState::new(Arc::new(api.clone())));
        let r = relay().await;
        let (st2, r2, rt) = (st.clone(), r.clone(), tokio::runtime::Handle::current());
        let t = std::thread::spawn(move || {
            let _g = rt.enter();
            st2.start_link(&r2, "GU7C", None)
        });
        tokio::time::sleep(Duration::from_millis(50)).await;
        st.stop_link();
        t.join().unwrap().unwrap();
        assert!(!st.link_running());
        assert_eq!(api.advertising(), None);
        r.stop().await;
    }

    #[tokio::test]
    async fn start_link_defaults_to_five_links_and_surfaces_backend_errors() {
        let api = MockBtLinkApi::new();
        let st = BtState::new(Arc::new(api.clone()));
        let r = relay().await;
        assert_eq!(st.start_link(&r, "ABCD", None).unwrap().max_links, 5);
        st.stop_link();
        api.fail_next_start(BtError::Unsupported("no radio".into()));
        let e = st.start_link(&r, "ABCD", None).unwrap_err();
        assert!(e.contains("no radio"), "{e}");
        assert!(!st.link_running());
        assert!(!st.low_rate_enabled(), "failed start leaves the stream off");
        r.stop().await;
    }

    #[tokio::test]
    async fn scanning_reports_sightings_and_notifies() {
        let api = MockBtLinkApi::new();
        let st = BtState::new(Arc::new(api.clone()));
        let n = Arc::new(AtomicUsize::new(0));
        let n2 = n.clone();
        st.scan_start(move || {
            n2.fetch_add(1, Ordering::SeqCst);
        })
        .unwrap();
        api.sight(&advert_uuid("K7P2", AdvertMode::Bluetooth), -48);
        for _ in 0..200 {
            if !st.nearby_rooms().is_empty() {
                break;
            }
            tokio::time::sleep(Duration::from_millis(5)).await;
        }
        assert_eq!(st.nearby_rooms()[0].code, "K7P2");
        assert!(n.load(Ordering::SeqCst) >= 1);
        st.scan_stop();
        assert!(!api.is_scanning());
        assert!(st.nearby_rooms().is_empty(), "no scan, nothing nearby");
    }

    #[test]
    fn the_event_payload_has_lan_and_bluetooth_lists() {
        let lan = [LanRoomDto {
            name: "Desk".into(),
            code: "ABCD".into(),
            host: "192.168.1.5".into(),
            port: 4000,
        }];
        let bt = [NearbyRoom {
            code: "K7P2".into(),
            mode: AdvertMode::Bluetooth,
            rssi: -50,
        }];
        let v = nearby_payload(&lan, &bt);
        assert_eq!(v["lan"][0]["code"], "ABCD");
        assert_eq!(v["lan"][0]["port"], 4000);
        assert_eq!(v["bluetooth"][0]["code"], "K7P2");
        assert_eq!(v["bluetooth"][0]["mode"], "bluetooth");
        assert_eq!(v["bluetooth"][0]["rssi"], -50);
        let cloud = nearby_payload(
            &[],
            &[NearbyRoom {
                code: "ABCD".into(),
                mode: AdvertMode::Cloud,
                rssi: -70,
            }],
        );
        assert_eq!(cloud["bluetooth"][0]["mode"], "cloud");
        assert_eq!(cloud["lan"].as_array().unwrap().len(), 0);
    }
}
