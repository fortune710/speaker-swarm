use swarm_btlink::platform::default_api;
use swarm_btlink::BtError;

/// The real backends are not implemented: they must say so, not pretend.
#[test]
fn the_os_backend_reports_unsupported_instead_of_faking_a_radio() {
    let api = default_api();
    assert!(matches!(
        api.start_advertising("5357524d-5350-4b52-8000-000159c5d927", 0),
        Err(BtError::Unsupported(m)) if !m.is_empty()
    ));
    assert!(matches!(api.start_scan(), Err(BtError::Unsupported(_))));
}
