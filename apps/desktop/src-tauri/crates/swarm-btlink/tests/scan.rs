use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Arc;
use std::time::Duration;
use swarm_btlink::{advert_uuid, AdvertMode, BtError, MockBtLinkApi, NearbyRoom, NearbyScanner};

fn scanner(api: &MockBtLinkApi, ttl: Duration) -> (NearbyScanner, Arc<AtomicUsize>) {
    let n = Arc::new(AtomicUsize::new(0));
    let n2 = n.clone();
    let s = NearbyScanner::start(Arc::new(api.clone()), ttl, move || {
        n2.fetch_add(1, Ordering::SeqCst);
    })
    .unwrap();
    (s, n)
}

async fn wait_for(mut f: impl FnMut() -> bool) {
    for _ in 0..400 {
        if f() {
            return;
        }
        tokio::time::sleep(Duration::from_millis(5)).await;
    }
    panic!("condition not met");
}

#[tokio::test]
async fn resolves_sightings_to_code_mode_and_rssi() {
    let api = MockBtLinkApi::new();
    let (s, changes) = scanner(&api, Duration::from_secs(60));
    assert!(api.is_scanning());
    api.sight(&advert_uuid("ABCD", AdvertMode::Cloud), -60);
    api.sight(&advert_uuid("K7P2", AdvertMode::Bluetooth), -42);
    wait_for(|| s.rooms().len() == 2).await;
    assert_eq!(
        s.rooms(),
        vec![
            NearbyRoom {
                code: "K7P2".into(),
                mode: AdvertMode::Bluetooth,
                rssi: -42
            },
            NearbyRoom {
                code: "ABCD".into(),
                mode: AdvertMode::Cloud,
                rssi: -60
            },
        ],
        "strongest first"
    );
    assert!(changes.load(Ordering::SeqCst) >= 1);
}

#[tokio::test]
async fn ignores_foreign_and_unresolvable_advertisements() {
    let api = MockBtLinkApi::new();
    let (s, _c) = scanner(&api, Duration::from_secs(60));
    api.sight("0000180f-0000-1000-8000-00805f9b34fb", -50);
    // Right prefix but a hash no room code has.
    api.sight("5357524d-5350-4b52-8000-000000000007", -50);
    api.sight(&advert_uuid("ABCD", AdvertMode::Cloud), -70);
    wait_for(|| s.rooms().len() == 1).await;
    assert_eq!(s.rooms()[0].code, "ABCD");
}

#[tokio::test]
async fn a_room_changing_mode_or_signal_updates_in_place() {
    let api = MockBtLinkApi::new();
    let (s, _c) = scanner(&api, Duration::from_secs(60));
    api.sight(&advert_uuid("ABCD", AdvertMode::Cloud), -80);
    wait_for(|| s.rooms().len() == 1).await;
    api.sight(&advert_uuid("ABCD", AdvertMode::Bluetooth), -55);
    wait_for(|| s.rooms()[0].mode == AdvertMode::Bluetooth).await;
    assert_eq!(s.rooms().len(), 1);
    assert_eq!(s.rooms()[0].rssi, -55);
}

#[tokio::test(start_paused = true)]
async fn rooms_expire_after_the_ttl_and_listeners_hear_about_it() {
    let api = MockBtLinkApi::new();
    let (s, changes) = scanner(&api, Duration::from_secs(10));
    api.sight(&advert_uuid("ABCD", AdvertMode::Cloud), -60);
    wait_for(|| s.rooms().len() == 1).await;
    let before = changes.load(Ordering::SeqCst);
    tokio::time::sleep(Duration::from_secs(13)).await;
    assert!(s.rooms().is_empty());
    assert!(changes.load(Ordering::SeqCst) > before, "removal notifies");
}

#[tokio::test]
async fn stop_stops_the_radio_and_start_errors_surface() {
    let api = MockBtLinkApi::new();
    let (s, _c) = scanner(&api, Duration::from_secs(60));
    s.stop();
    s.stop();
    assert!(!api.is_scanning());
    api.fail_next_start(BtError::Unsupported("nope".into()));
    let r = NearbyScanner::start(Arc::new(api.clone()), Duration::from_secs(1), || {});
    assert_eq!(r.err(), Some(BtError::Unsupported("nope".into())));
}
