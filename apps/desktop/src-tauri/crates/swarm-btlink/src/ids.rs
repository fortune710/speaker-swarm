//! Advertised service UUIDs and the code hash (ports `apps/mobile/src/discovery/ble.ts`).

pub const GATT_SERVICE_UUID: &str = "5357524d-5350-4b52-8000-0000ffff";
pub const PSM_CHARACTERISTIC_UUID: &str = "5357524d-5350-4b52-8000-0000fff0";
pub const GATT_RX_CHARACTERISTIC_UUID: &str = "5357524d-5350-4b52-8000-0000fff1";
pub const GATT_TX_CHARACTERISTIC_UUID: &str = "5357524d-5350-4b52-8000-0000fff2";

/// Cloud/LAN rooms ("heard nearby") vs rooms joined over the Bluetooth link.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum AdvertMode {
    Cloud,
    Bluetooth,
}

pub fn hash_room_code(_code: &str) -> u32 {
    unimplemented!()
}

pub fn advert_uuid(_code: &str, _mode: AdvertMode) -> String {
    unimplemented!()
}

pub fn parse_advert_uuid(_uuid: &str) -> Option<(u32, AdvertMode)> {
    unimplemented!()
}

/// The code whose hash this is, searched over the room-code space.
pub fn resolve_code_from_hash(_hash: u32) -> Option<String> {
    unimplemented!()
}
