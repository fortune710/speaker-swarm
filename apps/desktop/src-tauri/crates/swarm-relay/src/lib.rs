//! Embedded LAN relay for the Swarm desktop app (DEF-223) and mDNS
//! room discovery / local-only mode (DEF-224).
//!
//! Pure Rust, no Tauri dependency, so it is tested in CI without a webview.

pub mod audio;
pub mod discovery;
pub mod link;
pub mod local_only;
pub mod mdns;
mod rooms;
pub mod server;
pub mod tls;

pub use audio::{audio_class, AudioClass};
pub use discovery::{Discovery, InMemoryDiscovery, LanRoom};
pub use link::{Link, LinkClosed, LinkKind, LinkMessage, LinkSink, LinkStream, MockLink, MockPeer};
pub use local_only::{is_private_addr, lan_ipv4s, NetworkGuard};
pub use mdns::MdnsDiscovery;
pub use server::{
    share_url, start, AssetProvider, RelayConfig, RelayError, RelayHandle, StaticAssets,
};
