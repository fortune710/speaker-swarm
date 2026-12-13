use crate::discovery::Discovery;
use std::net::{IpAddr, SocketAddr};
use std::sync::Arc;
use std::time::Duration;

#[derive(Debug, thiserror::Error)]
pub enum RelayError {
    #[error("bind failed: {0}")]
    Bind(String),
}

/// Serves the web client bundle (backed by Tauri's embedded assets in the app).
pub trait AssetProvider: Send + Sync + 'static {
    fn get(&self, path: &str) -> Option<(String, Vec<u8>)>;
}

/// In-memory assets for tests.
#[derive(Default)]
pub struct StaticAssets;

impl AssetProvider for StaticAssets {
    fn get(&self, _path: &str) -> Option<(String, Vec<u8>)> {
        unimplemented!("DEF-223: serve embedded web bundle")
    }
}

#[derive(Clone, Debug)]
pub struct RelayConfig {
    pub bind: SocketAddr,
    pub max_nodes: usize,
    pub resume_grace: Duration,
    pub idle_timeout: Duration,
    /// Serve over HTTPS/WSS with a generated self-signed cert.
    pub tls: bool,
    /// No outbound connections, private interfaces only.
    pub local_only: bool,
    /// LAN addresses to put in the cert SANs and QR URL.
    pub lan_ips: Vec<IpAddr>,
}

impl Default for RelayConfig {
    fn default() -> Self {
        Self {
            bind: "127.0.0.1:0".parse().unwrap(),
            max_nodes: 30,
            resume_grace: Duration::from_secs(15),
            idle_timeout: Duration::from_secs(30 * 60),
            tls: false,
            local_only: true,
            lan_ips: vec![],
        }
    }
}

pub struct RelayHandle {
    _private: (),
}

impl RelayHandle {
    pub fn addr(&self) -> SocketAddr {
        unimplemented!()
    }
    pub fn is_running(&self) -> bool {
        unimplemented!()
    }
    /// Live-stream fan-out tasks currently running.
    pub fn active_streams(&self) -> usize {
        unimplemented!()
    }
    /// Idempotent. Frees the port and withdraws the room advert.
    pub async fn stop(&self) {
        unimplemented!()
    }
    /// Resolves once the relay has fully stopped (room dropped or stop()).
    pub async fn stopped(&self) {
        unimplemented!()
    }
}

pub async fn start(
    _cfg: RelayConfig,
    _assets: Arc<dyn AssetProvider>,
    _discovery: Arc<dyn Discovery>,
) -> Result<RelayHandle, RelayError> {
    unimplemented!("DEF-223: start relay")
}

/// QR/share URL: `https://<lan-ip>:<port>/join?code=XXXX`.
pub fn share_url(_lan_ip: IpAddr, _port: u16, _code: &str) -> String {
    unimplemented!()
}
