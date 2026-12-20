//! Accepts Bluetooth links and hands each to the relay as a `Link`.

use crate::api::{BtError, BtLinkApi};
use crate::ids::AdvertMode;
use std::sync::Arc;
use swarm_relay::Link;

#[derive(Clone, Debug)]
pub struct BtHostConfig {
    pub code: String,
    pub mode: AdvertMode,
    /// L2CAP PSM published in the PSM characteristic; 0 = GATT only.
    pub psm: u16,
    pub max_links: usize,
}

impl BtHostConfig {
    pub const DEFAULT_MAX_LINKS: usize = 5;
}

pub struct BtHost {}

impl BtHost {
    /// Advertises and serves links until `stop()` or until `until` resolves
    /// (pass the relay's `stopped()` so the advert ends with the room).
    pub fn start(
        _api: Arc<dyn BtLinkApi>,
        _cfg: BtHostConfig,
        _attach: impl Fn(Box<dyn Link>) + Send + Sync + 'static,
        _until: impl std::future::Future<Output = ()> + Send + 'static,
    ) -> Result<BtHost, BtError> {
        unimplemented!()
    }

    pub fn active_links(&self) -> usize {
        unimplemented!()
    }

    pub fn is_running(&self) -> bool {
        unimplemented!()
    }

    /// Idempotent. Stops advertising and accepting.
    pub fn stop(&self) {
        unimplemented!()
    }
}
