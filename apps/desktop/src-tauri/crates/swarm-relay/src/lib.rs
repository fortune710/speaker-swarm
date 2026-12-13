//! Embedded LAN relay for the Swarm Speaker desktop app (DEF-223) and mDNS
//! room discovery / local-only mode (DEF-224).
//!
//! Pure Rust, no Tauri dependency, so it is tested in CI without a webview.

pub mod discovery;
pub mod local_only;
mod rooms;
pub mod server;
pub mod tls;

pub use discovery::{Discovery, InMemoryDiscovery, LanRoom};
pub use local_only::{is_private_addr, NetworkGuard};
pub use server::{
    share_url, start, AssetProvider, RelayConfig, RelayError, RelayHandle, StaticAssets,
};
