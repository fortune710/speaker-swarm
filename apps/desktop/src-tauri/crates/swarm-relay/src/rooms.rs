//! Room state for the single room a LAN relay hosts. Pure bookkeeping: no
//! I/O beyond pushing messages onto per-connection channels.

use crate::audio::{audio_class, AudioClass};
use crate::link::LinkKind;
use crate::link::LinkMessage as Message;
use rand::Rng;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::sync::Arc;
use std::time::Duration;
use tokio::sync::{mpsc, Notify};
use tokio::time::Instant;

pub const ROOM_CODE_ALPHABET: &str = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
pub const ROOM_CODE_LENGTH: usize = 4;

/// Frames a connection may have queued before it counts as a slow receiver.
pub const OUTBOUND_QUEUE: usize = 1024;

/// Bounded outbound queue for one connection. Never blocks the sender: when
/// the queue is full, binary (live audio) frames are dropped and any other
/// frame marks the receiver as too slow, so its connection is closed.
#[derive(Clone)]
pub struct Tx {
    inner: mpsc::Sender<Message>,
    overflow: Arc<Notify>,
}

impl Tx {
    pub fn channel() -> (Tx, mpsc::Receiver<Message>) {
        Self::channel_with(OUTBOUND_QUEUE)
    }

    pub fn channel_with(cap: usize) -> (Tx, mpsc::Receiver<Message>) {
        let (inner, rx) = mpsc::channel(cap);
        (
            Tx {
                inner,
                overflow: Arc::new(Notify::new()),
            },
            rx,
        )
    }

    pub fn send(&self, m: Message) -> Result<(), ()> {
        match self.inner.try_send(m) {
            Ok(()) => Ok(()),
            Err(mpsc::error::TrySendError::Full(m)) => {
                if !matches!(m, Message::Binary(_)) {
                    self.overflow.notify_one();
                }
                Err(())
            }
            Err(mpsc::error::TrySendError::Closed(_)) => Err(()),
        }
    }

    /// Resolves when a non-droppable frame could not be queued.
    pub async fn overflowed(&self) {
        self.overflow.notified().await;
    }
}

/// Serialise a frame the relay generated. The web client's schema treats
/// optional fields as `string | undefined`, so a JSON `null` would make it drop
/// the whole frame: leave empty fields out instead. Never use this for frames a
/// client sent (see `text_raw`): their payloads may legitimately hold nulls.
pub fn text(v: &Value) -> Message {
    Message::Text(without_nulls(v).to_string())
}

/// Serialise a frame as is, for forwarding what a client sent.
pub fn text_raw(v: &Value) -> Message {
    Message::Text(v.to_string())
}

fn without_nulls(v: &Value) -> Value {
    match v {
        Value::Object(m) => Value::Object(
            m.iter()
                .filter(|(_, x)| !x.is_null())
                .map(|(k, x)| (k.clone(), without_nulls(x)))
                .collect(),
        ),
        Value::Array(a) => Value::Array(a.iter().map(without_nulls).collect()),
        other => other.clone(),
    }
}

pub fn rand_hex(bytes: usize) -> String {
    let mut rng = rand::thread_rng();
    (0..bytes)
        .map(|_| format!("{:02x}", rng.gen::<u8>()))
        .collect()
}

pub fn rand_code() -> String {
    let alphabet: Vec<char> = ROOM_CODE_ALPHABET.chars().collect();
    let mut rng = rand::thread_rng();
    (0..ROOM_CODE_LENGTH)
        .map(|_| alphabet[rng.gen_range(0..alphabet.len())])
        .collect()
}

pub struct Client {
    pub node_id: String,
    pub role: String,
    pub display_name: Option<String>,
    pub resume_token: String,
    pub conn_id: u64,
    pub tx: Tx,
    pub kind: LinkKind,
}

struct Pending {
    node_id: String,
    role: String,
    display_name: Option<String>,
    expires: Instant,
}

/// The frames that tell a joining node about a live stream already running.
pub struct StreamMeta {
    pub start: Value,
    pub config: Option<Value>,
}

pub struct Resumed {
    pub node_id: String,
    pub role: String,
    pub display_name: Option<String>,
}

pub struct Room {
    pub code: String,
    pub join_token: String,
    pub name: String,
    pub host_id: String,
    /// Bumped on every host disconnect/resume so stale grace timers do nothing.
    pub host_gen: u64,
    pub clients: HashMap<String, Client>,
    /// Active live streams by id, with what a late joiner needs to replay.
    pub streams: HashMap<String, StreamMeta>,
    pub last_activity: Instant,
    pending: HashMap<String, Pending>,
}

impl Room {
    pub fn new(name: String) -> Self {
        Self {
            code: rand_code(),
            join_token: rand_hex(16),
            name,
            host_id: String::new(),
            host_gen: 0,
            clients: HashMap::new(),
            streams: HashMap::new(),
            last_activity: Instant::now(),
            pending: HashMap::new(),
        }
    }

    /// True when `conn_id` is the live socket of `node_id`.
    pub fn owns(&self, node_id: &str, conn_id: u64) -> bool {
        self.clients
            .get(node_id)
            .is_some_and(|c| c.conn_id == conn_id)
    }

    pub fn touch(&mut self) {
        self.last_activity = Instant::now();
    }

    pub fn presence_of(c: &Client) -> Value {
        json!({
            "nodeId": c.node_id,
            "role": c.role,
            "displayName": c.display_name,
            "connected": true,
            "lastSeenHostMs": 0,
            "throwAllowed": false,
            "health": "ok",
        })
    }

    pub fn presence(&self) -> Vec<Value> {
        self.clients.values().map(Self::presence_of).collect()
    }

    pub fn broadcast(&self, msg: &Value, except: Option<&str>) {
        let m = text(msg);
        for c in self.clients.values() {
            if Some(c.node_id.as_str()) != except {
                let _ = c.tx.send(m.clone());
            }
        }
    }

    /// Forward a client's frame untouched (payload nulls included).
    pub fn broadcast_raw(&self, msg: &Value, except: Option<&str>) {
        let m = text_raw(msg);
        for c in self.clients.values() {
            if Some(c.node_id.as_str()) != except {
                let _ = c.tx.send(m.clone());
            }
        }
    }

    pub fn send_to_raw(&self, node_id: &str, msg: &Value) {
        if let Some(c) = self.clients.get(node_id) {
            let _ = c.tx.send(text_raw(msg));
        }
    }

    /// Audio goes to the links that want that stream: the normal one to
    /// WebSocket links, the 64 kbps one to Bluetooth links. Other binary frames
    /// reach everyone.
    pub fn broadcast_binary(&self, data: &[u8], except: Option<&str>) {
        let class = audio_class(data);
        for c in self.clients.values() {
            let wanted = match (class, c.kind) {
                (AudioClass::Other, _) => true,
                (AudioClass::Normal, LinkKind::WebSocket) => true,
                (AudioClass::LowRate, LinkKind::Bluetooth) => true,
                _ => false,
            };
            if wanted && Some(c.node_id.as_str()) != except {
                let _ = c.tx.send(Message::Binary(data.to_vec()));
            }
        }
    }

    pub fn park(&mut self, c: &Client, grace: Duration) {
        // Abandoned tokens are never presented again: drop them here.
        let now = Instant::now();
        self.pending.retain(|_, p| p.expires > now);
        self.pending.insert(
            c.resume_token.clone(),
            Pending {
                node_id: c.node_id.clone(),
                role: c.role.clone(),
                display_name: c.display_name.clone(),
                expires: Instant::now() + grace,
            },
        );
    }

    /// True when `token` belongs to a disconnected client still inside its grace.
    pub fn is_parked(&self, token: &str) -> bool {
        self.pending
            .get(token)
            .is_some_and(|p| p.expires > Instant::now())
    }

    #[cfg(test)]
    fn pending_len(&self) -> usize {
        self.pending.len()
    }

    /// Frames replayed to a node that joins while a stream is running.
    pub fn stream_replay(&self) -> Vec<Value> {
        let mut out = Vec::new();
        for m in self.streams.values() {
            out.push(m.start.clone());
            if let Some(c) = &m.config {
                out.push(c.clone());
            }
        }
        out
    }

    /// A reconnect can beat the server noticing the old socket died, so a
    /// resume token also matches a client that still looks connected.
    pub fn take_resume(&mut self, token: &str) -> Option<Resumed> {
        if let Some(id) = self
            .clients
            .values()
            .find(|c| c.resume_token == token)
            .map(|c| c.node_id.clone())
        {
            let old = self.clients.remove(&id)?;
            let _ = old.tx.send(Message::Close);
            return Some(Resumed {
                node_id: old.node_id,
                role: old.role,
                display_name: old.display_name,
            });
        }
        let p = self.pending.remove(token)?;
        (p.expires > Instant::now()).then_some(Resumed {
            node_id: p.node_id,
            role: p.role,
            display_name: p.display_name,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn client(n: &str) -> Client {
        let (tx, _rx) = Tx::channel();
        Client {
            node_id: n.into(),
            role: "node".into(),
            display_name: None,
            resume_token: format!("tok-{n}"),
            conn_id: 1,
            tx,
            kind: LinkKind::WebSocket,
        }
    }

    #[tokio::test(start_paused = true)]
    async fn park_drops_expired_entries() {
        let mut room = Room::new("r".into());
        room.park(&client("a"), Duration::from_secs(5));
        room.park(&client("b"), Duration::from_secs(5));
        assert_eq!(room.pending_len(), 2);
        tokio::time::advance(Duration::from_secs(6)).await;
        room.park(&client("c"), Duration::from_secs(5));
        assert_eq!(room.pending_len(), 1, "expired a and b are pruned");
        assert!(room.is_parked("tok-c"));
        assert!(!room.is_parked("tok-a"));
    }

    #[tokio::test]
    async fn full_queue_drops_audio_but_flags_control_frames() {
        let (tx, _rx) = Tx::channel_with(1);
        assert!(tx.send(Message::Binary(vec![1])).is_ok());
        assert!(
            tx.send(Message::Binary(vec![2])).is_err(),
            "audio is dropped"
        );
        let flagged = tokio::time::timeout(Duration::from_millis(50), tx.overflowed()).await;
        assert!(
            flagged.is_err(),
            "dropping audio must not mark the receiver slow"
        );
        assert!(tx.send(Message::Text("x".into())).is_err());
        tokio::time::timeout(Duration::from_millis(500), tx.overflowed())
            .await
            .expect("a dropped control frame marks the receiver slow");
    }
}
