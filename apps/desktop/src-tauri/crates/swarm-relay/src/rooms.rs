//! Room state for the single room a LAN relay hosts. Pure bookkeeping: no
//! I/O beyond pushing messages onto per-connection channels.

use axum::extract::ws::Message;
use rand::Rng;
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};
use std::time::Duration;
use tokio::sync::mpsc::UnboundedSender;
use tokio::time::Instant;

pub const ROOM_CODE_ALPHABET: &str = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
pub const ROOM_CODE_LENGTH: usize = 4;

pub type Tx = UnboundedSender<Message>;

pub fn text(v: &Value) -> Message {
    Message::Text(v.to_string())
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
}

struct Pending {
    node_id: String,
    role: String,
    display_name: Option<String>,
    expires: Instant,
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
    pub streams: HashSet<String>,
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
            streams: HashSet::new(),
            last_activity: Instant::now(),
            pending: HashMap::new(),
        }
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

    pub fn broadcast_binary(&self, data: &[u8], except: Option<&str>) {
        for c in self.clients.values() {
            if Some(c.node_id.as_str()) != except {
                let _ = c.tx.send(Message::Binary(data.to_vec()));
            }
        }
    }

    pub fn send_to(&self, node_id: &str, msg: &Value) {
        if let Some(c) = self.clients.get(node_id) {
            let _ = c.tx.send(text(msg));
        }
    }

    pub fn park(&mut self, c: &Client, grace: Duration) {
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
            let _ = old.tx.send(Message::Close(None));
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
