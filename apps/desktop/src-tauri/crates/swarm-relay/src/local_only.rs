use std::net::IpAddr;

/// Loopback, link-local and private (RFC 1918 / ULA) addresses.
pub fn is_private_addr(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v4) => v4.is_loopback() || v4.is_private() || v4.is_link_local(),
        IpAddr::V6(v6) => {
            let seg0 = v6.segments()[0];
            v6.is_loopback() || (seg0 & 0xfe00) == 0xfc00 || (seg0 & 0xffc0) == 0xfe80
        }
    }
}

/// Gate for every outbound connection in local-only mode (DEF-224).
pub struct NetworkGuard {
    local_only: bool,
}

impl NetworkGuard {
    pub fn local_only() -> Self {
        Self { local_only: true }
    }

    pub fn unrestricted() -> Self {
        Self { local_only: false }
    }

    /// Err when `ip` is not loopback / link-local / private.
    pub fn check_dial(&self, ip: IpAddr) -> Result<(), String> {
        if !self.local_only || is_private_addr(ip) {
            Ok(())
        } else {
            Err(format!(
                "local-only mode blocks outbound connection to {ip}"
            ))
        }
    }
}

/// This machine's private, non-loopback IPv4 addresses, in interface order.
/// Link-local (169.254/16) is skipped: it is rarely routable between phones.
pub fn lan_ipv4s() -> Vec<IpAddr> {
    local_ip_address::list_afinet_netifas()
        .unwrap_or_default()
        .into_iter()
        .map(|(_, ip)| ip)
        .filter(|ip| match ip {
            IpAddr::V4(v4) => v4.is_private(),
            IpAddr::V6(_) => false,
        })
        .collect()
}
