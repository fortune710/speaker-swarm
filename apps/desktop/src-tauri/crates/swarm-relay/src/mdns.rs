//! Real mDNS / Bonjour discovery of `_swarmspeaker._tcp` rooms (DEF-224).

use crate::discovery::{Discovery, LanRoom};
use mdns_sd::{ServiceDaemon, ServiceEvent, ServiceInfo};
use std::collections::HashMap;
use std::net::IpAddr;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

const SERVICE_TYPE: &str = "_swarmspeaker._tcp.local.";
/// A TXT entry is `key=value` in at most 255 bytes: leave room for `name=`.
const MAX_NAME_BYTES: usize = 250;
/// A room not re-announced within this long is treated as gone. mdns-sd's own
/// record TTL is 120 s, far beyond the 10 s bound a crashed host must meet.
const STALE_AFTER: Duration = Duration::from_secs(10);
/// Hosts re-announce (with a heartbeat counter) this often, well inside it.
const HEARTBEAT: Duration = Duration::from_secs(3);

/// Longest prefix of `s` that fits `max` bytes, cut on a character boundary.
pub(crate) fn truncate_utf8(s: &str, max: usize) -> &str {
    if s.len() <= max {
        return s;
    }
    let mut end = max;
    while !s.is_char_boundary(end) {
        end -= 1;
    }
    &s[..end]
}

/// A seen room is live while it was refreshed recently enough.
pub(crate) fn is_fresh(last_seen: Instant, now: Instant) -> bool {
    now.saturating_duration_since(last_seen) <= STALE_AFTER
}

struct Seen {
    room: LanRoom,
    last_seen: Instant,
}

struct Mine {
    room: LanRoom,
    announced: Instant,
    beat: u64,
}

#[derive(Default)]
struct Registry {
    /// Rooms seen on the network, by service full name.
    seen: HashMap<String, Seen>,
    /// Rooms this instance advertises, by code.
    mine: HashMap<String, Mine>,
}

pub struct MdnsDiscovery {
    daemon: ServiceDaemon,
    reg: Arc<Mutex<Registry>>,
}

impl MdnsDiscovery {
    pub fn new() -> Result<Self, String> {
        let daemon = ServiceDaemon::new().map_err(|e| e.to_string())?;
        let events = daemon.browse(SERVICE_TYPE).map_err(|e| e.to_string())?;
        let reg = Arc::new(Mutex::new(Registry::default()));
        let sink = reg.clone();
        std::thread::spawn(move || {
            // Ends when the daemon shuts down and the channel closes.
            while let Ok(ev) = events.recv() {
                let mut reg = sink.lock().unwrap();
                match ev {
                    ServiceEvent::ServiceResolved(info) => {
                        let code = info
                            .get_property_val_str("code")
                            .unwrap_or_default()
                            .to_string();
                        let name = info
                            .get_property_val_str("name")
                            .unwrap_or_default()
                            .to_string();
                        let host = info
                            .get_addresses()
                            .iter()
                            .find(|a| a.is_ipv4())
                            .or_else(|| info.get_addresses().iter().next())
                            .map(IpAddr::to_string)
                            .unwrap_or_default();
                        if !code.is_empty() {
                            let room = LanRoom {
                                name,
                                code,
                                host,
                                port: info.get_port(),
                            };
                            reg.seen.insert(
                                info.get_fullname().to_string(),
                                Seen {
                                    room,
                                    last_seen: Instant::now(),
                                },
                            );
                        }
                    }
                    ServiceEvent::ServiceRemoved(_, fullname) => {
                        reg.seen.remove(&fullname);
                    }
                    _ => {}
                }
            }
        });
        Ok(Self { daemon, reg })
    }

    fn fullname(code: &str) -> String {
        format!("{code}.{SERVICE_TYPE}")
    }
}

impl Drop for MdnsDiscovery {
    fn drop(&mut self) {
        let _ = self.daemon.shutdown();
    }
}

impl Discovery for MdnsDiscovery {
    fn advertise(&self, room: LanRoom) {
        let mut reg = self.reg.lock().unwrap();
        let beat = match reg.mine.get(&room.code) {
            // Unchanged and announced recently: nothing to do yet.
            Some(m) if m.room == room && m.announced.elapsed() < HEARTBEAT => return,
            Some(m) => m.beat + 1,
            None => 0,
        };
        // The heartbeat changes the TXT record on every refresh, so listeners
        // see a fresh announcement and a crashed host stops being refreshed.
        let beat_s = beat.to_string();
        let name = truncate_utf8(&room.name, MAX_NAME_BYTES);
        let props = [
            ("code", room.code.as_str()),
            ("name", name),
            ("hb", beat_s.as_str()),
        ];
        let host_name = format!("swarm-{}.local.", room.code.to_lowercase());
        let info = ServiceInfo::new(
            SERVICE_TYPE,
            &room.code,
            &host_name,
            room.host.as_str(),
            room.port,
            &props[..],
        );
        match info {
            Ok(info) => {
                if self.daemon.register(info).is_ok() {
                    reg.mine.insert(
                        room.code.clone(),
                        Mine {
                            room,
                            announced: Instant::now(),
                            beat,
                        },
                    );
                }
            }
            Err(e) => eprintln!("[relay] mDNS advert rejected: {e}"),
        }
    }

    fn withdraw(&self, code: &str) {
        self.reg.lock().unwrap().mine.remove(code);
        // Unregister sends goodbye packets, so peers drop the room at once.
        let _ = self.daemon.unregister(&Self::fullname(code));
    }

    fn rooms(&self) -> Vec<LanRoom> {
        let now = Instant::now();
        let mut rooms: Vec<LanRoom> = self
            .reg
            .lock()
            .unwrap()
            .seen
            .values()
            .filter(|s| is_fresh(s.last_seen, now))
            .map(|s| s.room.clone())
            .collect();
        rooms.sort_by(|a, b| a.code.cmp(&b.code));
        rooms
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn name_is_cut_on_a_char_boundary() {
        assert_eq!(truncate_utf8("short", 250), "short");
        let long = "é".repeat(200); // 400 bytes
        let cut = truncate_utf8(&long, 250);
        assert!(cut.len() <= 250 && cut.chars().all(|c| c == 'é'));
        assert_eq!(truncate_utf8(&"a".repeat(300), 250).len(), 250);
    }

    #[test]
    fn rooms_not_refreshed_in_time_are_stale() {
        let t0 = Instant::now();
        assert!(is_fresh(t0, t0 + Duration::from_secs(9)));
        assert!(!is_fresh(t0, t0 + Duration::from_secs(11)));
    }
}
