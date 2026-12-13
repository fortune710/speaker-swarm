//! Real mDNS / Bonjour discovery of `_swarmspeaker._tcp` rooms (DEF-224).

use crate::discovery::{Discovery, LanRoom};
use mdns_sd::{ServiceDaemon, ServiceEvent, ServiceInfo};
use std::collections::HashMap;
use std::net::IpAddr;
use std::sync::{Arc, Mutex};

const SERVICE_TYPE: &str = "_swarmspeaker._tcp.local.";

#[derive(Default)]
struct Registry {
    /// Rooms seen on the network, by service full name.
    seen: HashMap<String, LanRoom>,
    /// Rooms this instance advertises, by code, to skip duplicate announces.
    mine: HashMap<String, LanRoom>,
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
                            reg.seen.insert(info.get_fullname().to_string(), room);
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
        if reg.mine.get(&room.code) == Some(&room) {
            return; // unchanged: mDNS already re-announces on its own TTL
        }
        let props = [("code", room.code.as_str()), ("name", room.name.as_str())];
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
                    reg.mine.insert(room.code.clone(), room);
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
        let mut rooms: Vec<LanRoom> = self.reg.lock().unwrap().seen.values().cloned().collect();
        rooms.sort_by(|a, b| a.code.cmp(&b.code));
        rooms
    }
}
