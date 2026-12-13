//! DEF-223 lifecycle: stop/restart, a node leaving, and the relay stopping
//! whenever the hosted room drops.
mod common;
use common::*;
use serde_json::json;
use std::time::Duration;
use swarm_relay::Discovery;

#[tokio::test]
async fn stop_frees_the_port_and_is_idempotent() {
    let (h, _d) = start_relay(fast_cfg()).await;
    let addr = h.addr();
    assert!(h.is_running());
    h.stop().await;
    h.stop().await;
    assert!(!h.is_running());
    assert!(refuses_connections(addr).await);
    // Same port can be bound again.
    let mut cfg = fast_cfg();
    cfg.bind = addr;
    let (h2, _d2) = start_relay(cfg).await;
    assert_eq!(h2.addr(), addr);
    h2.stop().await;
}

#[tokio::test]
async fn node_leaving_is_removed_and_relay_keeps_running() {
    let (h, _d) = start_relay(fast_cfg()).await;
    let mut host = create_room(&h).await;
    let mut node = join(&h, &host.code).await;
    recv_until(&mut host.ws, |v| v["added"].is_array()).await;

    send(&mut node.ws, json!({"type": "room.leave"})).await;
    let delta = recv_until(&mut host.ws, |v| v["removed"].is_array()).await;
    assert_eq!(delta["removed"][0], node.id);
    assert!(
        closed_within_2s(&mut node.ws).await,
        "leaver's socket is closed"
    );

    assert!(h.is_running(), "host alone keeps the relay up");
    // Frames no longer reach the leaver, and it can rejoin.
    let mut again = join(&h, &host.code).await;
    send(
        &mut host.ws,
        json!({"type": "relay", "to": "*", "payload": 7}),
    )
    .await;
    assert_eq!(recv_type(&mut again.ws, "relay").await["payload"], 7);
}

async fn assert_relay_fully_stopped(
    h: &swarm_relay::RelayHandle,
    disc: &swarm_relay::InMemoryDiscovery,
) {
    let addr = h.addr();
    tokio::time::timeout(Duration::from_secs(2), h.stopped())
        .await
        .expect("relay did not stop");
    assert!(!h.is_running());
    assert_eq!(h.active_streams(), 0);
    assert!(disc.rooms().is_empty(), "advert withdrawn");
    assert!(refuses_connections(addr).await, "port freed");
}

#[tokio::test]
async fn host_leaving_closes_room_and_stops_relay() {
    let (h, d) = start_relay(fast_cfg()).await;
    let mut host = create_room(&h).await;
    let mut node = join(&h, &host.code).await;
    send(&mut host.ws, json!({"type": "room.leave"})).await;
    let closed = recv_type(&mut node.ws, "room.closed").await;
    assert_eq!(closed["reason"], "host_left");
    assert!(closed_within_2s(&mut node.ws).await);
    assert_relay_fully_stopped(&h, &d).await;
}

#[tokio::test]
async fn host_socket_dropping_past_grace_stops_relay() {
    let (h, d) = start_relay(fast_cfg()).await;
    let host = create_room(&h).await;
    let mut node = join(&h, &host.code).await;
    drop(host.ws);
    recv_type(&mut node.ws, "room.closed").await;
    assert_relay_fully_stopped(&h, &d).await;
}

#[tokio::test]
async fn host_reconnecting_inside_grace_keeps_relay_up() {
    let mut cfg = fast_cfg();
    cfg.resume_grace = Duration::from_millis(800);
    let (h, _d) = start_relay(cfg).await;
    let host = create_room(&h).await;
    let (code, resume) = (host.code.clone(), host.resume.clone());
    drop(host.ws);
    let mut ws = connect(&h).await;
    send(
        &mut ws,
        json!({"type": "room.join", "code": code, "resumeToken": resume}),
    )
    .await;
    assert_eq!(recv_type(&mut ws, "room.joined").await["role"], "host");
    tokio::time::sleep(Duration::from_millis(1000)).await;
    assert!(
        h.is_running(),
        "grace timer must be cancelled by the resume"
    );
}

#[tokio::test]
async fn idle_timeout_stops_relay() {
    let mut cfg = fast_cfg();
    cfg.idle_timeout = Duration::from_millis(300);
    let (h, d) = start_relay(cfg).await;
    let mut host = create_room(&h).await;
    recv_type(&mut host.ws, "room.closed").await;
    assert_relay_fully_stopped(&h, &d).await;
}

#[tokio::test]
async fn stop_during_a_live_stream_cancels_fanout() {
    let (h, d) = start_relay(fast_cfg()).await;
    let mut host = create_room(&h).await;
    let mut node = join(&h, &host.code).await;
    send(
        &mut host.ws,
        json!({"type": "stream.start", "streamId": "s1", "sourceKind": "system-audio", "codec": "opus"}),
    )
    .await;
    recv_type(&mut node.ws, "stream.start").await;
    assert_eq!(h.active_streams(), 1);
    h.stop().await;
    assert!(closed_within_2s(&mut node.ws).await);
    assert_relay_fully_stopped(&h, &d).await;
}
