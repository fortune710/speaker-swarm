use swarm_btlink::ids::{GATT_SERVICE_UUID, PSM_CHARACTERISTIC_UUID};
use swarm_btlink::{
    advert_uuid, hash_room_code, parse_advert_uuid, resolve_code_from_hash, AdvertMode,
};

// Vectors computed with `hashRoomCode` / `advertUuid` in apps/mobile/src/discovery/ble.ts.
const VECTORS: [(&str, u32, &str); 4] = [
    ("ABCD", 1506138407, "5357524d-5350-4b52-8000-000059c5d927"),
    ("K7P2", 105223451, "5357524d-5350-4b52-8000-00000645951b"),
    ("ZZZZ", 541777879, "5357524d-5350-4b52-8000-0000204adfd7"),
    ("2345", 2042670175, "5357524d-5350-4b52-8000-000079c0ac5f"),
];

#[test]
fn hash_and_cloud_uuid_match_the_typescript_implementation() {
    for (code, hash, uuid) in VECTORS {
        assert_eq!(hash_room_code(code), hash, "{code}");
        assert_eq!(advert_uuid(code, AdvertMode::Cloud), uuid, "{code}");
    }
}

#[test]
fn hash_is_case_insensitive() {
    assert_eq!(hash_room_code("abcd"), hash_room_code("ABCD"));
}

#[test]
fn bluetooth_mode_uses_the_0001_prefix() {
    assert_eq!(
        advert_uuid("ABCD", AdvertMode::Bluetooth),
        "5357524d-5350-4b52-8000-000159c5d927"
    );
}

#[test]
fn parse_reads_hash_and_mode_and_rejects_foreign_uuids() {
    assert_eq!(
        parse_advert_uuid("5357524d-5350-4b52-8000-000059c5d927"),
        Some((1506138407, AdvertMode::Cloud))
    );
    assert_eq!(
        parse_advert_uuid("5357524D-5350-4B52-8000-000159C5D927"),
        Some((1506138407, AdvertMode::Bluetooth))
    );
    assert_eq!(
        parse_advert_uuid("5357524d-5350-4b52-8000-000259c5d927"),
        None
    );
    assert_eq!(
        parse_advert_uuid("0000180f-0000-1000-8000-00805f9b34fb"),
        None
    );
    assert_eq!(
        parse_advert_uuid("5357524d-5350-4b52-8000-000059c5d92"),
        None
    );
    assert_eq!(
        parse_advert_uuid("5357524d-5350-4b52-8000-000059c5d92z"),
        None
    );
}

#[test]
fn resolves_a_hash_back_to_its_code() {
    for (code, hash, _) in VECTORS {
        assert_eq!(resolve_code_from_hash(hash).as_deref(), Some(code));
    }
    assert_eq!(
        resolve_code_from_hash(7),
        None,
        "no valid code has this hash"
    );
}

#[test]
fn gatt_uuids_are_the_ones_in_the_adr() {
    assert_eq!(GATT_SERVICE_UUID, "5357524d-5350-4b52-8000-00000000ffff");
    assert_eq!(
        PSM_CHARACTERISTIC_UUID,
        "5357524d-5350-4b52-8000-00000000fff0"
    );
}

/// CoreBluetooth throws (and aborts the app) on a malformed UUID: 8-4-4-4-12 hex digits.
#[test]
fn every_gatt_uuid_is_a_well_formed_128_bit_uuid() {
    use swarm_btlink::ids::{GATT_RX_CHARACTERISTIC_UUID, GATT_TX_CHARACTERISTIC_UUID};
    for u in [
        GATT_SERVICE_UUID,
        PSM_CHARACTERISTIC_UUID,
        GATT_RX_CHARACTERISTIC_UUID,
        GATT_TX_CHARACTERISTIC_UUID,
    ] {
        let groups: Vec<usize> = u.split('-').map(str::len).collect();
        assert_eq!(groups, vec![8, 4, 4, 4, 12], "{u}");
        assert!(u.chars().all(|c| c == '-' || c.is_ascii_hexdigit()), "{u}");
    }
}
