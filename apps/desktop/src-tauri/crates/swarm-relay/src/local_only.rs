use std::net::IpAddr;

pub fn is_private_addr(_ip: IpAddr) -> bool {
    unimplemented!()
}

/// Gate for every outbound connection in local-only mode.
pub struct NetworkGuard {
    _private: (),
}

impl NetworkGuard {
    pub fn local_only() -> Self {
        unimplemented!()
    }
    /// Err when `ip` is not loopback / link-local / RFC1918.
    pub fn check_dial(&self, _ip: IpAddr) -> Result<(), String> {
        unimplemented!()
    }
}
