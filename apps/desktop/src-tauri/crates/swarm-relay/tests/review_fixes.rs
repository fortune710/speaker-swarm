//! Regression tests for the PR review findings on the relay.
mod common;
use common::*;
use serde_json::json;
use std::sync::Arc;
use std::time::Duration;
use swarm_relay::{start, AssetProvider, InMemoryDiscovery, RelayConfig};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpStream;

#[tokio::test]
async fn node_joining_mid_stream_gets_the_stream_start_and_config() {
    let (h, _d) = start_relay(fast_cfg()).await;
    let mut host = create_room(&h).await;
    send(
        &mut host.ws,
        json!({"type": "stream.start", "streamId": "s1", "sourceKind": "browser-tab", "codec": "pcm", "playoutDelayMs": 300}),
    )
    .await;
    send(
        &mut host.ws,
        json!({"type": "stream.config", "streamId": "s1", "playoutDelayMs": 180}),
    )
    .await;
    tokio::time::sleep(Duration::from_millis(50)).await;
    let mut node = connect(&h).await;
    send(&mut node, json!({"type": "room.join", "code": host.code})).await;
    recv_type(&mut node, "room.joined").await;
    let start = recv_type(&mut node, "stream.start").await;
    assert_eq!(start["streamId"], "s1");
    assert_eq!(start["playoutDelayMs"], 300);
    let cfg = recv_type(&mut node, "stream.config").await;
    assert_eq!(
        cfg["playoutDelayMs"], 180,
        "the replay must carry the latest delay"
    );
    h.stop().await;
}

#[tokio::test]
async fn stopped_stream_is_not_replayed() {
    let (h, _d) = start_relay(fast_cfg()).await;
    let mut host = create_room(&h).await;
    send(
        &mut host.ws,
        json!({"type": "stream.start", "streamId": "s1"}),
    )
    .await;
    send(
        &mut host.ws,
        json!({"type": "stream.stop", "streamId": "s1"}),
    )
    .await;
    tokio::time::sleep(Duration::from_millis(50)).await;
    assert_eq!(h.active_streams(), 0);
    h.stop().await;
}

#[tokio::test]
async fn parked_resume_cannot_exceed_capacity() {
    let cfg = RelayConfig {
        max_nodes: 2, // host + one node
        resume_grace: Duration::from_secs(5),
        ..RelayConfig::default()
    };
    let (h, _d) = start_relay(cfg).await;
    let host = create_room(&h).await;
    let mut a = connect(&h).await;
    send(&mut a, json!({"type": "room.join", "code": host.code})).await;
    let joined = recv_type(&mut a, "room.joined").await;
    let token = joined["resumeToken"].as_str().unwrap().to_owned();
    drop(a); // A drops: parked, slot free
    tokio::time::sleep(Duration::from_millis(100)).await;
    let _b = join(&h, &host.code).await; // B takes the slot
    let mut a2 = connect(&h).await;
    send(
        &mut a2,
        json!({"type": "room.join", "code": host.code, "resumeToken": token}),
    )
    .await;
    let e = recv_type(&mut a2, "error").await;
    assert_eq!(e["code"], "ROOM_FULL");
    h.stop().await;
}

#[tokio::test]
async fn replaced_socket_cannot_leave_for_the_resumed_host() {
    let cfg = RelayConfig {
        resume_grace: Duration::from_millis(200),
        ..RelayConfig::default()
    };
    let (h, _d) = start_relay(cfg).await;
    let mut old = create_room(&h).await;
    // The host reconnects while its old socket is still open.
    let mut fresh = connect(&h).await;
    send(
        &mut fresh,
        json!({"type": "room.join", "code": old.code, "resumeToken": old.resume}),
    )
    .await;
    recv_type(&mut fresh, "room.joined").await;
    // The stale socket now tries to end the room.
    send(&mut old.ws, json!({"type": "room.leave"})).await;
    tokio::time::sleep(Duration::from_millis(500)).await;
    assert!(h.is_running(), "a replaced socket must not close the room");
    h.stop().await;
}

#[tokio::test]
async fn slow_receiver_does_not_grow_the_queue_without_bound() {
    let (h, _d) = start_relay(fast_cfg()).await;
    let mut host = create_room(&h).await;
    let _stalled = join(&h, &host.code).await; // never reads
    use futures_util::SinkExt;
    use tokio_tungstenite::tungstenite::Message;
    for _ in 0..20_000 {
        let _ = host.ws.send(Message::binary(vec![0u8; 4096])).await;
    }
    // The relay survives and the host still gets answers.
    send(&mut host.ws, json!({"type": "ping"})).await;
    recv_type(&mut host.ws, "pong").await;
    h.stop().await;
}

struct Everything;
impl AssetProvider for Everything {
    fn get(&self, path: &str) -> Option<(String, Vec<u8>)> {
        Some(("text/plain".into(), format!("served {path}").into_bytes()))
    }
}

async fn raw_get(addr: std::net::SocketAddr, target: &str) -> String {
    let mut s = TcpStream::connect(addr).await.unwrap();
    s.write_all(
        format!("GET {target} HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n").as_bytes(),
    )
    .await
    .unwrap();
    let mut out = String::new();
    s.read_to_string(&mut out).await.unwrap();
    out
}

#[tokio::test]
async fn static_handler_rejects_parent_directory_paths() {
    let disc = Arc::new(InMemoryDiscovery::new(Duration::from_secs(10)));
    let h = start(RelayConfig::default(), Arc::new(Everything), disc)
        .await
        .unwrap();
    assert!(raw_get(h.addr(), "/app.js")
        .await
        .starts_with("HTTP/1.1 200"));
    for bad in [
        "/../package.json",
        "/a/../../secret",
        "/%2e%2e/secret",
        "/..%2fsecret",
    ] {
        let r = raw_get(h.addr(), bad).await;
        assert!(
            r.starts_with("HTTP/1.1 404"),
            "{bad} must be 404, got {}",
            r.lines().next().unwrap_or("")
        );
    }
    h.stop().await;
}

#[tokio::test]
async fn stop_returns_even_if_a_client_never_finishes_the_tls_handshake() {
    let cfg = RelayConfig {
        tls: true,
        ..RelayConfig::default()
    };
    let (h, _d) = start_relay(cfg).await;
    let _idle = TcpStream::connect(h.addr()).await.unwrap(); // no ClientHello
    tokio::time::sleep(Duration::from_millis(50)).await;
    tokio::time::timeout(Duration::from_secs(5), h.stop())
        .await
        .expect("stop() must not hang on a stalled handshake");
    assert!(!h.is_running());
}

struct Big;
impl AssetProvider for Big {
    fn get(&self, _path: &str) -> Option<(String, Vec<u8>)> {
        Some((
            "application/octet-stream".into(),
            vec![0u8; 64 * 1024 * 1024],
        ))
    }
}

#[tokio::test]
async fn stop_ends_connections_even_when_a_peer_stops_reading() {
    let disc = Arc::new(InMemoryDiscovery::new(Duration::from_secs(10)));
    let h = start(RelayConfig::default(), Arc::new(Big), disc)
        .await
        .unwrap();
    // Ask for a huge body and never read it: the server's write blocks.
    let mut s = TcpStream::connect(h.addr()).await.unwrap();
    s.write_all(b"GET /big HTTP/1.1\r\nHost: x\r\n\r\n")
        .await
        .unwrap();
    tokio::time::sleep(Duration::from_millis(200)).await;
    assert_eq!(h.open_connections(), 1);
    tokio::time::timeout(Duration::from_secs(6), h.stop())
        .await
        .expect("stop() must not wait forever on a stalled peer");
    assert_eq!(
        h.open_connections(),
        0,
        "no connection task may outlive stop()"
    );
}

struct Blocked;
impl AssetProvider for Blocked {
    fn get(&self, _path: &str) -> Option<(String, Vec<u8>)> {
        std::thread::sleep(Duration::from_secs(3)); // a stuck disk read
        None
    }
}

#[tokio::test]
async fn stop_does_not_wait_on_a_blocked_asset_lookup() {
    let disc = Arc::new(InMemoryDiscovery::new(Duration::from_secs(10)));
    let h = start(RelayConfig::default(), Arc::new(Blocked), disc)
        .await
        .unwrap();
    let mut s = TcpStream::connect(h.addr()).await.unwrap();
    s.write_all(b"GET /x HTTP/1.1\r\nHost: x\r\n\r\n")
        .await
        .unwrap();
    tokio::time::sleep(Duration::from_millis(200)).await;
    assert_eq!(h.open_connections(), 1);
    tokio::time::timeout(Duration::from_secs(5), h.stop())
        .await
        .expect("stop() hung on the blocked lookup");
    assert_eq!(
        h.open_connections(),
        0,
        "the connection task must have ended"
    );
}

#[tokio::test]
async fn stop_ends_a_websocket_whose_peer_stopped_reading() {
    use futures_util::{SinkExt, StreamExt};
    use tokio_tungstenite::tungstenite::Message;
    let (h, _d) = start_relay(fast_cfg()).await;
    let mut host = create_room(&h).await;
    let mut stalled = join(&h, &host.code).await; // joins, then never reads
    for _ in 0..3_000 {
        let _ = host.ws.send(Message::binary(vec![0u8; 64 * 1024])).await;
    }
    tokio::time::sleep(Duration::from_millis(200)).await;
    assert!(
        h.open_connections() >= 2,
        "http connections plus ws tasks are tracked"
    );
    tokio::time::timeout(Duration::from_secs(8), h.stop())
        .await
        .expect("stop() must not hang on a stalled websocket");
    assert_eq!(
        h.open_connections(),
        0,
        "ws and writer tasks must have ended"
    );
    // The peer now reads: it must see the connection end, not hang on a
    // socket the relay still holds open. (Buffered frames come first.)
    let ended = tokio::time::timeout(Duration::from_secs(5), async {
        loop {
            match stalled.ws.next().await {
                None | Some(Err(_)) | Some(Ok(Message::Close(_))) => return,
                _ => {}
            }
        }
    })
    .await;
    assert!(
        ended.is_ok(),
        "the stalled peer never saw the websocket close"
    );
}

#[tokio::test]
async fn relayed_payloads_keep_their_nulls() {
    let (h, _d) = start_relay(fast_cfg()).await;
    let mut host = create_room(&h).await;
    let mut node = join(&h, &host.code).await;
    send(
        &mut host.ws,
        json!({"type": "relay", "to": "*", "payload": {"value": null, "list": [null, 1]}}),
    )
    .await;
    let got = recv_type(&mut node.ws, "relay").await;
    assert_eq!(got["payload"], json!({"value": null, "list": [null, 1]}));
    h.stop().await;
}

#[tokio::test]
async fn a_peer_whose_writer_gave_up_is_dropped_from_the_room() {
    use futures_util::SinkExt;
    use tokio_tungstenite::tungstenite::Message;
    let cfg = RelayConfig {
        write_timeout: Duration::from_millis(300),
        resume_grace: Duration::from_secs(30),
        ..RelayConfig::default()
    };
    let (h, _d) = start_relay(cfg).await;
    let mut host = create_room(&h).await;
    let stalled = join(&h, &host.code).await; // never reads
    for _ in 0..3_000 {
        let _ = host.ws.send(Message::binary(vec![0u8; 64 * 1024])).await;
    }
    // Its writer times out; the reader must then run the disconnect path, so
    // the host is told the node is gone instead of it keeping a dead slot.
    let removed = recv_until(&mut host.ws, |v| {
        v["type"] == "presence.delta"
            && v["removed"]
                .as_array()
                .is_some_and(|r| r.iter().any(|x| *x == json!(stalled.id)))
    })
    .await;
    assert_eq!(removed["type"], "presence.delta");
    h.stop().await;
}
