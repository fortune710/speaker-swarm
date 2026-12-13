//! The desktop app's own webview cannot trust the relay's self-signed cert, so
//! when serving HTTPS to phones the relay also listens on plain loopback.
mod common;
use common::*;
use std::sync::Arc;
use std::time::Duration;
use swarm_relay::{start, InMemoryDiscovery, RelayConfig, StaticAssets};

fn cfg() -> RelayConfig {
    RelayConfig {
        tls: true,
        host_loopback: true,
        lan_ips: vec!["127.0.0.1".parse().unwrap()],
        ..RelayConfig::default()
    }
}

async fn relay() -> swarm_relay::RelayHandle {
    start(
        cfg(),
        Arc::new(StaticAssets),
        Arc::new(InMemoryDiscovery::new(Duration::from_secs(10))),
    )
    .await
    .unwrap()
}

#[tokio::test]
async fn host_can_create_and_a_node_can_join_over_plain_loopback() {
    let h = relay().await;
    let lb = h.loopback_addr().expect("loopback listener");
    assert!(lb.ip().is_loopback());
    assert_ne!(lb, h.addr());
    let (ws, _) = tokio_tungstenite::connect_async(format!("ws://{lb}/ws"))
        .await
        .unwrap();
    let mut host = ws;
    send(&mut host, serde_json::json!({"type": "room.create"})).await;
    let created = recv_type(&mut host, "room.created").await;
    let code = created["code"].as_str().unwrap();
    let (mut node, _) = tokio_tungstenite::connect_async(format!("ws://{lb}/ws"))
        .await
        .unwrap();
    send(
        &mut node,
        serde_json::json!({"type": "room.join", "code": code}),
    )
    .await;
    recv_type(&mut node, "room.joined").await;
    h.stop().await;
}

#[tokio::test]
async fn stop_frees_both_ports_and_stopped_waits_for_both() {
    let h = relay().await;
    let (lan, lb) = (h.addr(), h.loopback_addr().unwrap());
    h.stop().await;
    assert!(!h.is_running());
    assert!(refuses_connections(lan).await);
    assert!(refuses_connections(lb).await);
}

#[tokio::test]
async fn no_loopback_listener_unless_requested() {
    let h = start(
        RelayConfig::default(),
        Arc::new(StaticAssets),
        Arc::new(InMemoryDiscovery::new(Duration::from_secs(1))),
    )
    .await
    .unwrap();
    assert!(h.loopback_addr().is_none());
    h.stop().await;
}
