//! Per-OS backends.
//!
//! macOS has a GATT-only CoreBluetooth backend (`macos.rs`, not hardware verified);
//! Linux and Windows are not implemented.
//!
//! For the OSes without one: Advertising a GATT peripheral with an L2CAP
//! channel (CoreBluetooth `CBPeripheralManager`, BlueZ `LEAdvertisingManager1` +
//! `GattManager1` + an `AF_BLUETOOTH` L2CAP listener, Windows
//! `GattServiceProvider`) is native code that cannot be written or checked
//! without a radio and a second device. Rather than fake it, each backend
//! reports [`BtError::Unsupported`] and says what is missing. They are the only
//! thing a real backend has to replace: everything above `BtLinkApi` is built
//! and tested against `MockBtLinkApi`.

use crate::api::{BtError, BtLinkApi, BtLinkConn, Sighting};
use futures_util::future::BoxFuture;
use futures_util::FutureExt;
use std::sync::Arc;

#[cfg(target_os = "macos")]
const BACKEND: &str = "macOS backend is GATT-only; this stub is unused there";
#[cfg(target_os = "linux")]
const BACKEND: &str = "Linux BlueZ backend not implemented (needs BlueZ D-Bus GATT/advertising + L2CAP listener, unverified on hardware)";
#[cfg(windows)]
const BACKEND: &str = "Windows GATT backend not implemented (GattServiceProvider; Windows has no L2CAP server, GATT only, unverified on hardware)";
#[cfg(not(any(target_os = "macos", target_os = "linux", windows)))]
const BACKEND: &str = "Bluetooth link is not available on this OS";

/// The OS backend; every call reports `Unsupported` until a real one exists.
#[cfg_attr(target_os = "macos", allow(dead_code))]
pub struct UnsupportedApi;

impl BtLinkApi for UnsupportedApi {
    fn start_advertising(&self, _service_uuid: &str, _psm: u16) -> Result<(), BtError> {
        Err(BtError::Unsupported(BACKEND.into()))
    }
    fn stop_advertising(&self) {}
    fn accept(&self) -> BoxFuture<'_, Option<Box<dyn BtLinkConn>>> {
        async { None }.boxed()
    }
    fn start_scan(&self) -> Result<(), BtError> {
        Err(BtError::Unsupported(BACKEND.into()))
    }
    fn stop_scan(&self) {}
    fn supported(&self) -> bool {
        false
    }
    fn next_sighting(&self) -> BoxFuture<'_, Option<Sighting>> {
        async { None }.boxed()
    }
}

#[cfg(target_os = "macos")]
pub fn default_api() -> Arc<dyn BtLinkApi> {
    Arc::new(crate::macos::MacosApi::new())
}

#[cfg(not(target_os = "macos"))]
pub fn default_api() -> Arc<dyn BtLinkApi> {
    Arc::new(UnsupportedApi)
}
