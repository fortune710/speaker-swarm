//! The relay protocol suite over an in-memory `Link` instead of a WebSocket:
//! proves `handle_socket` depends only on the `Link` abstraction.
mod common;
use common::*;
use serde_json::{json, Value};
use std::time::Duration;
use swarm_relay::{LinkKind, LinkMessage, MockLink, MockPeer, RelayHandle};

fn attach(h: &RelayHandle) -> MockPeer {
    let (link, peer) = MockLink::pair(LinkKind::Bluetooth);
    h.attach_link(Box::new(link));
    peer
}

async fn recv_json(p: &mut MockPeer, pred: impl Fn(&Value) -> bool) -> Value {
    let fut = async {
        while let Some(m) = p.recv().await {
            if let LinkMessage::Text(t) = m {
                let v: Value = serde_json::from_str(&t).unwrap();
                if pred(&v) {
                    return v;
                }
            }
        }
        panic!("link closed before expected message");
    };
    tokio::time::timeout(Duration::from_secs(2), fut)
        .await
        .expect("timed out")
}

fn msg(v: Value) -> LinkMessage {
    let mut v = v;
    v["v"] = json!(1);
    LinkMessage::Text(v.to_string())
}

async fn peer_closed(p: &mut MockPeer) -> bool {
    let fut = async {
        loop {
            match p.recv().await {
                None | Some(LinkMessage::Close) => return true,
                _ => {}
            }
        }
    };
    tokio::time::timeout(Duration::from_secs(2), fut)
        .await
        .unwrap_or(false)
}

#[tokio::test]
async fn join_over_a_link_gets_room_joined() {
    let (h, _d) = start_relay(fast_cfg()).await;
    let host = create_room(&h).await;
    let mut p = attach(&h);
    p.send(msg(
        json!({"type": "room.join", "code": host.code, "displayName": "bt"}),
    ));
    let joined = recv_json(&mut p, |v| v["type"] == "room.joined").await;
    assert_eq!(joined["role"], "node");
    assert!(joined["nodeId"].is_string());
    // Ping works the same way.
    p.send(msg(json!({"type": "ping"})));
    recv_json(&mut p, |v| v["type"] == "pong").await;
}

#[tokio::test]
async fn resume_inside_grace_over_a_link() {
    let (h, _d) = start_relay(fast_cfg()).await;
    let host = create_room(&h).await;
    let mut p = attach(&h);
    p.send(msg(json!({"type": "room.join", "code": host.code})));
    let joined = recv_json(&mut p, |v| v["type"] == "room.joined").await;
    let (id, token) = (
        joined["nodeId"].as_str().unwrap().to_string(),
        joined["resumeToken"].as_str().unwrap().to_string(),
    );
    p.close();
    drop(p);
    let mut p2 = attach(&h);
    p2.send(msg(
        json!({"type": "room.join", "code": host.code, "resumeToken": token}),
    ));
    let again = recv_json(&mut p2, |v| v["type"] == "room.joined").await;
    assert_eq!(again["nodeId"], id.as_str());
}

#[tokio::test]
async fn room_close_disconnects_links() {
    let (h, _d) = start_relay(fast_cfg()).await;
    let mut host = create_room(&h).await;
    let mut p = attach(&h);
    p.send(msg(json!({"type": "room.join", "code": host.code})));
    recv_json(&mut p, |v| v["type"] == "room.joined").await;
    send(&mut host.ws, json!({"type": "room.leave"})).await;
    let closed = recv_json(&mut p, |v| v["type"] == "room.closed").await;
    assert_eq!(closed["reason"], "host_left");
    assert!(
        peer_closed(&mut p).await,
        "link is closed after room.closed"
    );
}

#[tokio::test]
async fn room_full_over_a_link() {
    let mut cfg = fast_cfg();
    cfg.max_nodes = 2;
    let (h, _d) = start_relay(cfg).await;
    let host = create_room(&h).await;
    let mut a = attach(&h);
    a.send(msg(json!({"type": "room.join", "code": host.code})));
    recv_json(&mut a, |v| v["type"] == "room.joined").await;
    let mut b = attach(&h);
    b.send(msg(json!({"type": "room.join", "code": host.code})));
    let e = recv_json(&mut b, |v| v["type"] == "error").await;
    assert_eq!(e["code"], "ROOM_FULL");
}

#[tokio::test]
async fn binary_fan_out_from_a_link_host_and_to_a_link_node() {
    let (h, _d) = start_relay(fast_cfg()).await;
    // The host itself is on a link; one node is a WebSocket, one is a link.
    let mut host = attach(&h);
    host.send(msg(json!({"type": "room.create"})));
    let created = recv_json(&mut host, |v| v["type"] == "room.created").await;
    let code = created["code"].as_str().unwrap().to_string();
    let mut ws_node = join(&h, &code).await;
    let mut link_node = attach(&h);
    link_node.send(msg(json!({"type": "room.join", "code": code})));
    recv_json(&mut link_node, |v| v["type"] == "room.joined").await;
    host.send(LinkMessage::Binary(vec![9, 8, 7]));
    let got = tokio::time::timeout(Duration::from_secs(2), async {
        loop {
            match link_node.recv().await {
                Some(LinkMessage::Binary(b)) => return b,
                Some(_) => {}
                None => panic!("closed"),
            }
        }
    })
    .await
    .expect("binary reaches the link node");
    assert_eq!(got, vec![9, 8, 7]);
    use futures_util::StreamExt;
    let ws_got = tokio::time::timeout(Duration::from_secs(2), async {
        loop {
            if let Some(Ok(tokio_tungstenite::tungstenite::Message::Binary(b))) =
                ws_node.ws.next().await
            {
                return b;
            }
        }
    })
    .await
    .expect("binary reaches the websocket node");
    assert_eq!(ws_got, vec![9, 8, 7]);
}
