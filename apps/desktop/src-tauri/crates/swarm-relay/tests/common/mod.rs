#![allow(dead_code)]
use futures_util::{SinkExt, StreamExt};
use serde_json::{json, Value};
use std::sync::Arc;
use std::time::Duration;
use swarm_relay::{start, InMemoryDiscovery, RelayConfig, RelayHandle, StaticAssets};
use tokio::net::TcpStream;
use tokio_tungstenite::{connect_async, tungstenite::Message, MaybeTlsStream, WebSocketStream};

pub type Ws = WebSocketStream<MaybeTlsStream<TcpStream>>;

pub fn fast_cfg() -> RelayConfig {
    RelayConfig {
        resume_grace: Duration::from_millis(200),
        idle_timeout: Duration::from_secs(60),
        ..RelayConfig::default()
    }
}

pub async fn start_relay(cfg: RelayConfig) -> (RelayHandle, Arc<InMemoryDiscovery>) {
    let disc = Arc::new(InMemoryDiscovery::new(Duration::from_secs(10)));
    let h = start(cfg, Arc::new(StaticAssets), disc.clone())
        .await
        .expect("start");
    (h, disc)
}

pub async fn connect(h: &RelayHandle) -> Ws {
    let (ws, _) = connect_async(format!("ws://{}/ws", h.addr()))
        .await
        .expect("ws connect");
    ws
}

pub async fn send(ws: &mut Ws, v: Value) {
    let mut v = v;
    v["v"] = json!(1);
    ws.send(Message::text(v.to_string())).await.unwrap();
}

/// Next JSON message matching `pred`, or panic after 2s.
pub async fn recv_until(ws: &mut Ws, pred: impl Fn(&Value) -> bool) -> Value {
    let fut = async {
        while let Some(Ok(m)) = ws.next().await {
            if let Message::Text(t) = m {
                let v: Value = serde_json::from_str(&t).unwrap();
                if pred(&v) {
                    return v;
                }
            }
        }
        panic!("socket closed before expected message");
    };
    tokio::time::timeout(Duration::from_secs(2), fut)
        .await
        .expect("timed out")
}

pub async fn recv_type(ws: &mut Ws, t: &str) -> Value {
    recv_until(ws, |v| v["type"] == t).await
}

/// True once the socket is closed (or a Close frame arrives) within 2s.
pub async fn closed_within_2s(ws: &mut Ws) -> bool {
    let fut = async {
        loop {
            match ws.next().await {
                None | Some(Err(_)) | Some(Ok(Message::Close(_))) => return true,
                _ => {}
            }
        }
    };
    tokio::time::timeout(Duration::from_secs(2), fut)
        .await
        .unwrap_or(false)
}

pub struct Host {
    pub ws: Ws,
    pub code: String,
    pub resume: String,
}

pub async fn create_room(h: &RelayHandle) -> Host {
    let mut ws = connect(h).await;
    send(&mut ws, json!({"type": "room.create"})).await;
    let created = recv_type(&mut ws, "room.created").await;
    Host {
        ws,
        code: created["code"].as_str().unwrap().to_string(),
        resume: created["resumeToken"].as_str().unwrap().to_string(),
    }
}

pub struct Node {
    pub ws: Ws,
    pub id: String,
}

pub async fn join(h: &RelayHandle, code: &str) -> Node {
    let mut ws = connect(h).await;
    send(&mut ws, json!({"type": "room.join", "code": code})).await;
    let joined = recv_type(&mut ws, "room.joined").await;
    Node {
        ws,
        id: joined["nodeId"].as_str().unwrap().to_string(),
    }
}

/// Port is free: nothing accepts connections there any more.
pub async fn refuses_connections(addr: std::net::SocketAddr) -> bool {
    tokio::time::sleep(Duration::from_millis(50)).await;
    TcpStream::connect(addr).await.is_err()
}
