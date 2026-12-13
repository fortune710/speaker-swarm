use std::sync::Arc;
use std::time::Duration;

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct LanRoom {
    pub name: String,
    pub code: String,
    pub host: String,
    pub port: u16,
}

/// mDNS `_swarmspeaker._tcp` advertise / browse. Real impl uses `mdns-sd`;
/// tests use [`InMemoryDiscovery`].
pub trait Discovery: Send + Sync + 'static {
    fn advertise(&self, room: LanRoom);
    fn withdraw(&self, code: &str);
    fn rooms(&self) -> Vec<LanRoom>;
}

/// Two "instances" sharing one registry model two desktops on one LAN.
#[derive(Clone, Default)]
pub struct InMemoryDiscovery {
    _private: Arc<()>,
}

impl InMemoryDiscovery {
    pub fn new(_ttl: Duration) -> Self {
        unimplemented!()
    }
}

impl Discovery for InMemoryDiscovery {
    fn advertise(&self, _room: LanRoom) {
        unimplemented!()
    }
    fn withdraw(&self, _code: &str) {
        unimplemented!()
    }
    fn rooms(&self) -> Vec<LanRoom> {
        unimplemented!()
    }
}
