//! Nearby rooms heard over Bluetooth (the desktop as a viewer).

use crate::api::{BtError, BtLinkApi};
use crate::ids::AdvertMode;
use std::sync::Arc;
use std::time::Duration;

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct NearbyRoom {
    pub code: String,
    pub mode: AdvertMode,
    pub rssi: i16,
}

pub struct NearbyScanner {}

impl NearbyScanner {
    /// `on_change` fires when the set of rooms (or a room's mode) changes.
    pub fn start(
        _api: Arc<dyn BtLinkApi>,
        _ttl: Duration,
        _on_change: impl Fn() + Send + Sync + 'static,
    ) -> Result<Self, BtError> {
        unimplemented!()
    }

    /// Rooms seen within the TTL, strongest signal first.
    pub fn rooms(&self) -> Vec<NearbyRoom> {
        unimplemented!()
    }

    pub fn stop(&self) {
        unimplemented!()
    }
}
