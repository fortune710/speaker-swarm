//! DEF-224: LAN discovery and local-only mode.
mod common;
use common::*;
use serde_json::json;
use std::net::IpAddr;
use std::sync::Arc;
use std::time::Duration;
use swarm_relay::{is_private_addr, Discovery, InMemoryDiscovery, LanRoom, NetworkGuard};

fn room(code: &str) -> LanRoom {
    LanRoom {
        name: "Living room".into(),
        code: code.into(),
        host: "192.168.1.20".into(),
        port: 8443,
    }
}

#[tokio::test(start_paused = true)]
async fn second_instance_sees_the_first_rooms_within_3s() {
    let lan = Arc::new(InMemoryDiscovery::new(Duration::from_secs(10)));
    let a: Arc<dyn Discovery> = lan.clone();
    let b: Arc<dyn Discovery> = lan.clone();
    a.advertise(room("ABCD"));
    tokio::time::sleep(Duration::from_secs(3)).await;
    assert_eq!(b.rooms(), vec![room("ABCD")]);
}

#[tokio::test(start_paused = true)]
async fn closed_rooms_disappear_within_10s() {
    let lan = InMemoryDiscovery::new(Duration::from_secs(10));
    lan.advertise(room("ABCD"));
    lan.withdraw("ABCD");
    assert!(lan.rooms().is_empty(), "goodbye removes immediately");

    // Crash without goodbye: TTL expiry removes it.
    lan.advertise(room("WXYZ"));
    tokio::time::sleep(Duration::from_secs(10)).await;
    assert!(lan.rooms().is_empty());
}

#[tokio::test]
async fn relay_advertises_on_create_and_withdraws_when_room_ends() {
    let (h, d) = start_relay(fast_cfg()).await;
    assert!(
        d.rooms().is_empty(),
        "nothing advertised before a room exists"
    );
    let mut host = create_room(&h).await;
    let rooms = d.rooms();
    assert_eq!(rooms.len(), 1);
    assert_eq!(rooms[0].code, host.code);
    assert_eq!(rooms[0].port, h.addr().port());
    send(&mut host.ws, json!({"type": "room.leave"})).await;
    tokio::time::timeout(Duration::from_secs(2), h.stopped())
        .await
        .unwrap();
    assert!(d.rooms().is_empty());
}

#[test]
fn private_ranges_only() {
    for ok in [
        "127.0.0.1",
        "10.1.2.3",
        "172.16.0.9",
        "192.168.0.1",
        "169.254.1.1",
        "::1",
    ] {
        assert!(is_private_addr(ok.parse::<IpAddr>().unwrap()), "{ok}");
    }
    for bad in ["8.8.8.8", "1.1.1.1", "172.32.0.1"] {
        assert!(!is_private_addr(bad.parse::<IpAddr>().unwrap()), "{bad}");
    }
}

#[test]
fn local_only_guard_blocks_every_public_dial() {
    let g = NetworkGuard::local_only();
    assert!(g.check_dial("192.168.1.5".parse().unwrap()).is_ok());
    assert!(g.check_dial("8.8.8.8".parse().unwrap()).is_err());
}

#[tokio::test]
async fn local_only_relay_binds_a_private_interface() {
    let (h, _d) = start_relay(fast_cfg()).await;
    assert!(is_private_addr(h.addr().ip()));
    h.stop().await;
}

#[tokio::test]
async fn local_only_rejects_a_public_bind() {
    let mut cfg = fast_cfg();
    cfg.bind = "0.0.0.0:0".parse().unwrap(); // all interfaces incl. public
    let res = swarm_relay::start(
        cfg,
        Arc::new(swarm_relay::StaticAssets),
        Arc::new(InMemoryDiscovery::new(Duration::from_secs(10))),
    )
    .await;
    assert!(
        res.is_err(),
        "local-only must refuse to listen on every interface"
    );
}
