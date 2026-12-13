use std::net::IpAddr;

pub struct CertBundle {
    pub cert_der: Vec<u8>,
    pub key_der: Vec<u8>,
    pub sans: Vec<String>,
}

/// Self-signed cert whose SANs cover the LAN IPs and localhost.
pub fn generate_cert(_ips: &[IpAddr]) -> CertBundle {
    unimplemented!("DEF-223: self-signed LAN cert")
}
