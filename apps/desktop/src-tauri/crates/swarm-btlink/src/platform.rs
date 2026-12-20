//! Per-OS backends. None is implemented: each reports `Unsupported`.
use crate::api::BtLinkApi;
use std::sync::Arc;

pub fn default_api() -> Arc<dyn BtLinkApi> {
    unimplemented!()
}
