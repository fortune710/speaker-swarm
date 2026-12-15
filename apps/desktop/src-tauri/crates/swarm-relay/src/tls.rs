use rcgen::{CertificateParams, DistinguishedName, KeyPair, SanType};
use std::net::IpAddr;

pub struct CertBundle {
    pub cert_der: Vec<u8>,
    pub key_der: Vec<u8>,
    pub sans: Vec<String>,
}

/// Self-signed cert whose SANs cover the LAN IPs, `localhost` and loopback.
/// Phones accept the warning once; the page is then a secure context, which
/// `getUserMedia` (mic calibration) requires.
pub fn generate_cert(ips: &[IpAddr]) -> CertBundle {
    let mut sans = vec!["localhost".to_string(), "127.0.0.1".to_string()];
    for ip in ips {
        let s = ip.to_string();
        if !sans.contains(&s) {
            sans.push(s);
        }
    }
    let mut params = CertificateParams::default();
    params.distinguished_name = DistinguishedName::new();
    params.subject_alt_names = sans
        .iter()
        .map(|s| match s.parse::<IpAddr>() {
            Ok(ip) => SanType::IpAddress(ip),
            Err(_) => SanType::DnsName(s.clone().try_into().expect("valid dns name")),
        })
        .collect();
    let key = KeyPair::generate().expect("generate key");
    let cert = params.self_signed(&key).expect("self-sign");
    CertBundle {
        cert_der: cert.der().to_vec(),
        key_der: key.serialize_der(),
        sans,
    }
}
