use swarm_btlink::platform::default_api;

/// Linux and Windows have no backend yet: they must say so, not pretend.
#[cfg(not(target_os = "macos"))]
#[test]
fn the_os_backend_reports_unsupported_instead_of_faking_a_radio() {
    use swarm_btlink::BtError;
    let api = default_api();
    assert!(!api.supported());
    assert!(matches!(
        api.start_advertising("5357524d-5350-4b52-8000-000159c5d927", 0),
        Err(BtError::Unsupported(m)) if !m.is_empty()
    ));
    assert!(matches!(api.start_scan(), Err(BtError::Unsupported(_))));
}

/// On macOS the backend exists. Asking for support must not touch the radio
/// (creating a CoreBluetooth manager raises the system permission prompt).
#[cfg(target_os = "macos")]
#[test]
fn macos_has_a_backend_and_scanning_is_still_unsupported() {
    use swarm_btlink::BtError;
    let api = default_api();
    assert!(api.supported());
    assert!(matches!(api.start_scan(), Err(BtError::Unsupported(_))));
}
