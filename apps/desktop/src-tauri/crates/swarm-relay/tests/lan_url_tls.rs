//! DEF-223 secure context: HTTPS with a self-signed cert covering the LAN IP.
use std::net::IpAddr;
use swarm_relay::{share_url, tls::generate_cert};

#[test]
fn share_url_is_https_on_a_private_lan_ip() {
    let ip: IpAddr = "192.168.1.20".parse().unwrap();
    assert_eq!(
        share_url(ip, 8443, "ABCD"),
        "https://192.168.1.20:8443/join?c=ABCD"
    );
}

#[test]
#[should_panic(expected = "private")]
fn share_url_refuses_public_ips() {
    let _ = share_url("8.8.8.8".parse().unwrap(), 8443, "ABCD");
}

#[test]
fn cert_sans_cover_lan_ip_and_localhost() {
    let ips: Vec<IpAddr> = vec!["192.168.1.20".parse().unwrap(), "10.0.0.5".parse().unwrap()];
    let c = generate_cert(&ips);
    for want in ["192.168.1.20", "10.0.0.5", "localhost", "127.0.0.1"] {
        assert!(
            c.sans.iter().any(|s| s == want),
            "missing SAN {want}: {:?}",
            c.sans
        );
    }
    assert!(!c.cert_der.is_empty() && !c.key_der.is_empty());
}

#[tokio::test]
async fn https_listener_answers_healthz_over_tls() {
    use std::{sync::Arc, time::Duration};
    use swarm_relay::{start, InMemoryDiscovery, RelayConfig, StaticAssets};
    let cfg = RelayConfig {
        tls: true,
        lan_ips: vec!["127.0.0.1".parse().unwrap()],
        ..RelayConfig::default()
    };
    let h = start(
        cfg,
        Arc::new(StaticAssets),
        Arc::new(InMemoryDiscovery::new(Duration::from_secs(10))),
    )
    .await
    .unwrap();
    // A plain-HTTP request to the TLS port must not return a join page.
    let mut s = tokio::net::TcpStream::connect(h.addr()).await.unwrap();
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    s.write_all(b"GET /healthz HTTP/1.1\r\nHost: x\r\n\r\n")
        .await
        .unwrap();
    let mut buf = vec![0u8; 64];
    let n = tokio::time::timeout(Duration::from_secs(1), s.read(&mut buf))
        .await
        .unwrap_or(Ok(0))
        .unwrap_or(0);
    assert!(
        !String::from_utf8_lossy(&buf[..n]).contains("200 OK"),
        "plain HTTP must not be served"
    );
    h.stop().await;
}

#[tokio::test]
async fn tls_handshake_succeeds_and_serves_healthz_and_ws_over_tls() {
    use std::{sync::Arc, time::Duration};
    use swarm_relay::{start, InMemoryDiscovery, RelayConfig, StaticAssets};
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio_rustls::rustls::{
        self,
        pki_types::{CertificateDer, ServerName},
        RootCertStore,
    };

    let cfg = RelayConfig {
        tls: true,
        lan_ips: vec!["127.0.0.1".parse().unwrap()],
        ..RelayConfig::default()
    };
    let h = start(
        cfg,
        Arc::new(StaticAssets),
        Arc::new(InMemoryDiscovery::new(Duration::from_secs(10))),
    )
    .await
    .unwrap();
    let mut roots = RootCertStore::empty();
    roots
        .add(CertificateDer::from(
            h.cert_der().expect("https exposes its cert"),
        ))
        .unwrap();
    #[allow(deprecated)]
    let provider = Arc::new(rustls::crypto::ring::default_provider());
    let client_cfg = rustls::ClientConfig::builder_with_provider(provider)
        .with_safe_default_protocol_versions()
        .unwrap()
        .with_root_certificates(roots)
        .with_no_client_auth();
    let connector = tokio_rustls::TlsConnector::from(Arc::new(client_cfg));
    let tcp = tokio::net::TcpStream::connect(h.addr()).await.unwrap();
    let name = ServerName::try_from("127.0.0.1").unwrap();
    let mut tls = connector
        .connect(name, tcp)
        .await
        .expect("TLS handshake against the LAN IP SAN");
    tls.write_all(b"GET /healthz HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n")
        .await
        .unwrap();
    let mut body = String::new();
    tls.read_to_string(&mut body).await.ok();
    assert!(
        body.contains("200 OK") && body.contains("\"ok\":true"),
        "{body}"
    );
    h.stop().await;
}
