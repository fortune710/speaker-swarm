//! Tauri commands for the Bluetooth data link (host side) and nearby discovery
//! (viewer side). The logic lives in [`BtState`] so it is tested against the mock
//! Bluetooth API; the commands are thin wrappers.

use crate::LanRoomDto;
use serde::Serialize;
use serde_json::Value;
use std::sync::{Arc, Mutex};
use swarm_btlink::{BtHost, BtLinkApi, NearbyRoom, NearbyScanner};
use swarm_relay::RelayHandle;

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
}

impl BtState {
    pub fn new(api: Arc<dyn BtLinkApi>) -> Self {
        Self {
            api,
            host: Mutex::new(None),
            scanner: Mutex::new(None),
        }
    }

    /// Advertise the room over Bluetooth and serve links into the relay. Also turns
    /// the 64 kbps Opus stream on. Must run inside a tokio runtime.
    pub fn start_link(
        &self,
        _relay: &RelayHandle,
        _code: &str,
        _max_links: Option<usize>,
    ) -> Result<BtLinkInfo, String> {
        unimplemented!()
    }

    /// Idempotent. Stops advertising and the low-rate stream.
    pub fn stop_link(&self) {
        unimplemented!()
    }

    pub fn link_running(&self) -> bool {
        unimplemented!()
    }

    pub fn scan_start(&self, _on_change: impl Fn() + Send + Sync + 'static) -> Result<(), String> {
        unimplemented!()
    }

    pub fn scan_stop(&self) {
        unimplemented!()
    }

    pub fn nearby_rooms(&self) -> Vec<NearbyRoom> {
        unimplemented!()
    }
}

/// The `nearby://changed` event body: LAN rooms (mDNS) and Bluetooth sightings.
pub fn nearby_payload(_lan: &[LanRoomDto], _bt: &[NearbyRoom]) -> Value {
    unimplemented!()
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

    #[tokio::test]
    async fn start_link_advertises_the_bluetooth_uuid_and_enables_the_low_rate_stream() {
        let api = MockBtLinkApi::new();
        let st = BtState::new(Arc::new(api.clone()));
        let r = relay().await;
        let info = st.start_link(&r, "ABCD", Some(3)).unwrap();
        assert_eq!(info.service_uuid, advert_uuid("ABCD", AdvertMode::Bluetooth));
        assert_eq!(info.max_links, 3);
        assert_eq!(api.advertising(), Some((info.service_uuid.clone(), info.psm)));
        assert!(st.link_running());
        assert!(crate::capture::bluetooth_stream_enabled());
        st.stop_link();
        st.stop_link();
        assert_eq!(api.advertising(), None);
        assert!(!st.link_running());
        assert!(!crate::capture::bluetooth_stream_enabled());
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
        assert!(!crate::capture::bluetooth_stream_enabled(), "failed start leaves the stream off");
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
            &[NearbyRoom { code: "ABCD".into(), mode: AdvertMode::Cloud, rssi: -70 }],
        );
        assert_eq!(cloud["bluetooth"][0]["mode"], "cloud");
        assert_eq!(cloud["lan"].as_array().unwrap().len(), 0);
    }
}
