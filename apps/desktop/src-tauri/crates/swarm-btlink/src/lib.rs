//! Host side of the Bluetooth LE data link (ADR 0005).
//!
//! Everything above the OS is pure Rust and tested on every CI runner against
//! [`api::MockBtLinkApi`]: the frame codec, the link host (limits, relay
//! adaptation, lifecycle) and nearby scanning. The per-OS backends are thin and
//! currently return `Unsupported`; none has run on hardware.

pub mod advert;
pub mod api;
pub mod frame;
pub mod gatt;
pub mod host;
pub mod ids;
#[cfg(target_os = "macos")]
pub mod macos;
pub mod platform;
pub mod scan;

pub use api::{
    BtError, BtLinkApi, BtLinkConn, LinkTransport, MockBtLinkApi, MockCentral, Sighting,
};
pub use frame::{encode, Frame, FrameDecoder, FrameError, FrameKind, MAX_PAYLOAD};
pub use host::{BtHost, BtHostConfig};
pub use ids::{advert_uuid, hash_room_code, parse_advert_uuid, resolve_code_from_hash, AdvertMode};
pub use scan::{NearbyRoom, NearbyScanner};
