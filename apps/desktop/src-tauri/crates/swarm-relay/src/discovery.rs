use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tokio::time::Instant;

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct LanRoom {
    pub name: String,
    pub code: String,
    pub host: String,
    pub port: u16,
}

/// mDNS `_swarmspeaker._tcp` advertise / browse. The real implementation uses
/// `mdns-sd`; tests use [`InMemoryDiscovery`].
pub trait Discovery: Send + Sync + 'static {
    /// Idempotent: re-advertising refreshes the entry's TTL.
    fn advertise(&self, room: LanRoom);
    fn withdraw(&self, code: &str);
    fn rooms(&self) -> Vec<LanRoom>;
}

/// Clones share one registry, so two "instances" model two desktops on one LAN.
/// Entries expire `ttl` after their last advertise (a crash sends no goodbye).
#[derive(Clone)]
pub struct InMemoryDiscovery {
    ttl: Duration,
    rooms: Arc<Mutex<HashMap<String, (LanRoom, Instant)>>>,
}

impl InMemoryDiscovery {
    pub fn new(ttl: Duration) -> Self {
        Self {
            ttl,
            rooms: Arc::default(),
        }
    }
}

impl Discovery for InMemoryDiscovery {
    fn advertise(&self, room: LanRoom) {
        self.rooms
            .lock()
            .unwrap()
            .insert(room.code.clone(), (room, Instant::now()));
    }

    fn withdraw(&self, code: &str) {
        self.rooms.lock().unwrap().remove(code);
    }

    fn rooms(&self) -> Vec<LanRoom> {
        let now = Instant::now();
        let mut map = self.rooms.lock().unwrap();
        map.retain(|_, (_, at)| now.duration_since(*at) < self.ttl);
        let mut out: Vec<LanRoom> = map.values().map(|(r, _)| r.clone()).collect();
        out.sort_by(|a, b| a.code.cmp(&b.code));
        out
    }
}
