//! Advertised service UUIDs and the code hash (ports `apps/mobile/src/discovery/ble.ts`).

use std::collections::HashMap;
use std::sync::{Mutex, OnceLock};

pub const GATT_SERVICE_UUID: &str = "5357524d-5350-4b52-8000-00000000ffff";
pub const PSM_CHARACTERISTIC_UUID: &str = "5357524d-5350-4b52-8000-00000000fff0";
pub const GATT_RX_CHARACTERISTIC_UUID: &str = "5357524d-5350-4b52-8000-00000000fff1";
pub const GATT_TX_CHARACTERISTIC_UUID: &str = "5357524d-5350-4b52-8000-00000000fff2";

/// Cloud/LAN rooms ("heard nearby") vs rooms joined over the Bluetooth link.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum AdvertMode {
    Cloud,
    Bluetooth,
}

const PREFIX_CLOUD: &str = "5357524d-5350-4b52-8000-0000";
const PREFIX_BLUETOOTH: &str = "5357524d-5350-4b52-8000-0001";
/// Same alphabet and length as `packages/core` (`ROOM_CODE_ALPHABET`, `ROOM_CODE_LENGTH`).
const ROOM_CODE_ALPHABET: &str = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
const ROOM_CODE_LENGTH: usize = 4;

/// 32-bit FNV-1a over the salted, upper-cased code (UTF-16 units, like the TS version).
pub fn hash_room_code(code: &str) -> u32 {
    let mut h: u32 = 0x811c_9dc5;
    for unit in format!("swarm.ble.v1:{}", code.to_uppercase()).encode_utf16() {
        h ^= u32::from(unit);
        h = h.wrapping_mul(0x0100_0193);
    }
    h
}

pub fn advert_uuid(code: &str, mode: AdvertMode) -> String {
    let prefix = match mode {
        AdvertMode::Cloud => PREFIX_CLOUD,
        AdvertMode::Bluetooth => PREFIX_BLUETOOTH,
    };
    format!("{prefix}{:08x}", hash_room_code(code))
}

pub fn parse_advert_uuid(uuid: &str) -> Option<(u32, AdvertMode)> {
    let u = uuid.to_ascii_lowercase();
    if u.len() != 36 {
        return None;
    }
    let mode = if u.starts_with(PREFIX_CLOUD) {
        AdvertMode::Cloud
    } else if u.starts_with(PREFIX_BLUETOOTH) {
        AdvertMode::Bluetooth
    } else {
        return None;
    };
    let hex = &u[PREFIX_CLOUD.len()..];
    if hex.len() != 8
        || !hex
            .bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
    {
        return None;
    }
    u32::from_str_radix(hex, 16).ok().map(|h| (h, mode))
}

const MAX_CACHED: usize = 256;

fn cache() -> &'static Mutex<HashMap<u32, Option<String>>> {
    static CACHE: OnceLock<Mutex<HashMap<u32, Option<String>>>> = OnceLock::new();
    CACHE.get_or_init(Default::default)
}

/// The code whose hash this is, searched over the room-code space (about 0.9M
/// codes). Answers, misses included, are cached in a bounded map: adverts are
/// untrusted and a flood of unknown hashes must not cost a search each.
pub fn resolve_code_from_hash(hash: u32) -> Option<String> {
    if let Some(hit) = cache().lock().unwrap().get(&hash) {
        return hit.clone();
    }
    let alphabet: Vec<char> = ROOM_CODE_ALPHABET.chars().collect();
    let mut idx = [0usize; ROOM_CODE_LENGTH];
    let mut found = None;
    'search: loop {
        let code: String = idx.iter().map(|&i| alphabet[i]).collect();
        if hash_room_code(&code) == hash {
            found = Some(code);
            break;
        }
        let mut pos = ROOM_CODE_LENGTH;
        loop {
            if pos == 0 {
                break 'search;
            }
            pos -= 1;
            idx[pos] += 1;
            if idx[pos] < alphabet.len() {
                break;
            }
            idx[pos] = 0;
        }
    }
    let mut c = cache().lock().unwrap();
    if c.len() >= MAX_CACHED {
        c.clear();
    }
    c.insert(hash, found.clone());
    found
}
