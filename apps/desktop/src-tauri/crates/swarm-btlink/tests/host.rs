use std::sync::{Arc, Mutex};
use std::time::Duration;
use swarm_btlink::ids::{GATT_RX_CHARACTERISTIC_UUID, GATT_TX_CHARACTERISTIC_UUID};
use swarm_btlink::{
    advert_uuid, AdvertMode, BtError, BtHost, BtHostConfig, LinkTransport, MockBtLinkApi,
};
use swarm_relay::{InMemoryDiscovery, Link, LinkMessage, RelayConfig, StaticAssets};
use tokio::sync::oneshot;

fn cfg(max_links: usize) -> BtHostConfig {
    BtHostConfig {
        code: "ABCD".into(),
        mode: AdvertMode::Bluetooth,
        psm: 0x0081,
        max_links,
    }
}

type Collected = Arc<Mutex<Vec<Box<dyn Link>>>>;

fn start_collecting(api: &MockBtLinkApi, max: usize) -> (BtHost, Collected, oneshot::Sender<()>) {
    let got: Collected = Arc::default();
    let g = got.clone();
    let (stop_tx, stop_rx) = oneshot::channel::<()>();
    let host = BtHost::start(
        Arc::new(api.clone()),
        cfg(max),
        move |l| g.lock().unwrap().push(l),
        async move {
            let _ = stop_rx.await;
        },
    )
    .unwrap();
    (host, got, stop_tx)
}

async fn wait_for(mut f: impl FnMut() -> bool) {
    for _ in 0..400 {
        if f() {
            return;
        }
        tokio::time::sleep(Duration::from_millis(5)).await;
    }
    panic!("condition not met within 2s");
}

#[tokio::test]
async fn advertises_the_bluetooth_uuid_and_psm_and_stops_idempotently() {
    let api = MockBtLinkApi::new();
    let (host, _got, _tx) = start_collecting(&api, 5);
    assert_eq!(
        api.advertising(),
        Some((advert_uuid("ABCD", AdvertMode::Bluetooth), 0x0081))
    );
    assert!(host.is_running());
    host.stop();
    host.stop();
    assert_eq!(api.advertising(), None);
    assert!(!host.is_running());
}

#[tokio::test]
async fn advertising_ends_when_the_room_ends() {
    let api = MockBtLinkApi::new();
    let (host, _got, tx) = start_collecting(&api, 5);
    assert!(api.advertising().is_some());
    tx.send(()).unwrap();
    wait_for(|| api.advertising().is_none()).await;
    assert!(!host.is_running());
}

#[tokio::test]
async fn a_failing_backend_surfaces_its_error_and_leaves_nothing_advertised() {
    let api = MockBtLinkApi::new();
    api.fail_next_start(BtError::Unsupported("no radio".into()));
    let r = BtHost::start(Arc::new(api.clone()), cfg(5), |_| {}, async {});
    assert_eq!(r.err(), Some(BtError::Unsupported("no radio".into())));
    assert_eq!(api.advertising(), None);
}

#[tokio::test]
async fn adapts_a_fragmented_central_to_a_relay_link_and_back() {
    for (transport, mtu) in [
        (LinkTransport::L2cap, 512),
        (LinkTransport::Gatt, 20),
        (LinkTransport::Gatt, 3),
    ] {
        let api = MockBtLinkApi::new();
        let (_host, got, _tx) = start_collecting(&api, 5);
        let mut central = api.connect(transport, mtu);
        central.send_text("{\"v\":1,\"type\":\"ping\"}");
        central.send_binary(&[5; 700]);
        wait_for(|| !got.lock().unwrap().is_empty()).await;
        let link = got.lock().unwrap().remove(0);
        assert_eq!(link.kind(), swarm_relay::LinkKind::Bluetooth);
        let (mut sink, mut stream) = link.split();
        assert_eq!(
            stream.recv().await,
            Some(LinkMessage::Text("{\"v\":1,\"type\":\"ping\"}".into()))
        );
        assert_eq!(stream.recv().await, Some(LinkMessage::Binary(vec![5; 700])));
        // Host to central: larger than the MTU, split by the host.
        sink.send(LinkMessage::Text("x".repeat(1000)))
            .await
            .unwrap();
        sink.send(LinkMessage::Binary(vec![1, 2, 3])).await.unwrap();
        let f1 = central.recv_frame().await.unwrap();
        assert_eq!(f1.payload, "x".repeat(1000).into_bytes());
        assert_eq!(central.recv_frame().await.unwrap().payload, vec![1, 2, 3]);
        sink.close().await;
        drop(sink);
        assert!(
            central.recv_frame().await.is_none(),
            "closed link ends the central"
        );
    }
}

#[tokio::test]
async fn a_malformed_frame_closes_the_link() {
    let api = MockBtLinkApi::new();
    let (_host, got, _tx) = start_collecting(&api, 5);
    let central = api.connect(LinkTransport::L2cap, 512);
    central.send_raw(&[7, 0, 0, 0, 1, 0]); // unknown type
    wait_for(|| !got.lock().unwrap().is_empty()).await;
    let (_sink, mut stream) = got.lock().unwrap().remove(0).split();
    assert_eq!(stream.recv().await, None);
}

#[tokio::test]
async fn enforces_the_max_link_count_and_frees_slots() {
    let api = MockBtLinkApi::new();
    let (host, got, _tx) = start_collecting(&api, 2);
    let mut c1 = api.connect(LinkTransport::L2cap, 512);
    let _c2 = api.connect(LinkTransport::L2cap, 512);
    wait_for(|| got.lock().unwrap().len() == 2).await;
    assert_eq!(host.active_links(), 2);
    let mut c3 = api.connect(LinkTransport::L2cap, 512);
    assert!(
        tokio::time::timeout(Duration::from_secs(2), c3.recv_frame())
            .await
            .unwrap()
            .is_none(),
        "third link is refused (closed)"
    );
    assert_eq!(
        got.lock().unwrap().len(),
        2,
        "the refused link never reaches the relay"
    );
    // First central hangs up and the relay drops its link: a slot frees.
    c1.disconnect();
    let first = got.lock().unwrap().remove(0);
    let (sink, mut stream) = first.split();
    assert_eq!(stream.recv().await, None);
    drop((sink, stream));
    wait_for(|| host.active_links() == 1).await;
    let _c4 = api.connect(LinkTransport::L2cap, 512);
    wait_for(|| got.lock().unwrap().len() == 2).await;
}

#[tokio::test]
async fn serves_the_real_relay_protocol_end_to_end_over_bluetooth() {
    let relay = swarm_relay::start(
        RelayConfig::default(),
        Arc::new(StaticAssets),
        Arc::new(InMemoryDiscovery::new(Duration::from_secs(10))),
    )
    .await
    .unwrap();
    let api = MockBtLinkApi::new();
    let r2 = relay.clone();
    let r3 = relay.clone();
    let _host = BtHost::start(
        Arc::new(api.clone()),
        cfg(5),
        move |l| r2.attach_link(l),
        async move { r3.stopped().await },
    )
    .unwrap();
    let mut central = api.connect(LinkTransport::Gatt, 20);
    central.send_text(r#"{"v":1,"type":"room.create","displayName":"Desk"}"#);
    let created = central.recv_frame().await.unwrap();
    let v: serde_json::Value = serde_json::from_slice(&created.payload).unwrap();
    assert_eq!(v["type"], "room.created");
    let code = v["code"].as_str().unwrap().to_string();

    let mut node = api.connect(LinkTransport::L2cap, 185);
    node.send_text(&format!(r#"{{"v":1,"type":"room.join","code":"{code}"}}"#));
    loop {
        let f = node.recv_frame().await.unwrap();
        let v: serde_json::Value = serde_json::from_slice(&f.payload).unwrap();
        if v["type"] == "room.joined" {
            break;
        }
    }
    central.send_binary(&[4, 4, 4]);
    loop {
        let f = node.recv_frame().await.unwrap();
        if f.kind == swarm_btlink::FrameKind::Binary {
            assert_eq!(f.payload, vec![4, 4, 4]);
            break;
        }
    }
    // Stopping the relay closes the link and ends the advert.
    relay.stop().await;
    let drained = tokio::time::timeout(Duration::from_secs(2), async {
        while node.recv_frame().await.is_some() {}
    })
    .await;
    assert!(drained.is_ok(), "the node's link is closed");
    for _ in 0..200 {
        if api.advertising().is_none() {
            break;
        }
        tokio::time::sleep(Duration::from_millis(5)).await;
    }
    assert_eq!(api.advertising(), None);
}

#[test]
fn characteristic_uuids_for_the_gatt_fallback_are_distinct() {
    assert_ne!(GATT_RX_CHARACTERISTIC_UUID, GATT_TX_CHARACTERISTIC_UUID);
}
