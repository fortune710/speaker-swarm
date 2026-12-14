//! macOS capture strategy and adapter logic (DEF-218).
//!
//! Everything here is plain Rust over the [`MacApi`] trait so it is unit-tested
//! on every CI runner. The real CoreAudio / ScreenCaptureKit FFI implements
//! `MacApi` and is validated on hardware (docs/capture-acceptance.md).

use crate::backend::{BackendEvent, CaptureBackend, RawBuffer, SourceInfo, StartParams};
use crate::exclusion::Origin;
use crate::permission::PermissionState;
use crate::CaptureError;

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub struct MacVersion {
    pub major: u32,
    pub minor: u32,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Strategy {
    /// CoreAudio process tap (`AudioHardwareCreateProcessTap`), macOS 14.2+. Supports excluding our own process.
    ProcessTap,
    /// ScreenCaptureKit audio, macOS 13.0–14.1. No driver to install; needs Screen Recording permission.
    ScreenCaptureKit,
    /// A virtual loopback driver (BlackHole) the user routes output through.
    VirtualDevice,
}

/// Pick how to capture. `None` means unsupported (macOS < 13 per the NFR).
///
/// Trade-offs (ADR 0003): the process tap (14.2+) is the only path that can
/// exclude our own process at the OS level and needs no driver. ScreenCaptureKit
/// covers 13.0–14.1 with no install but reuses the Screen Recording permission.
/// A virtual driver (BlackHole) is the last resort: it works everywhere but the
/// user must route output through it and we cannot exclude ourselves.
pub fn choose_strategy(
    v: MacVersion,
    virtual_driver_installed: bool,
    sck_available: bool,
) -> Option<Strategy> {
    if v >= (MacVersion {
        major: 14,
        minor: 2,
    }) {
        Some(Strategy::ProcessTap)
    } else if v.major < 13 {
        None
    } else if sck_available {
        Some(Strategy::ScreenCaptureKit)
    } else if virtual_driver_installed {
        Some(Strategy::VirtualDevice)
    } else {
        None
    }
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub enum TccStatus {
    NotDetermined,
    Denied,
    Authorized,
}

#[derive(Debug, Clone, PartialEq)]
pub enum MacEvent {
    Buffer {
        host_ms: f64,
        data: Vec<f32>,
        rate: u32,
        channels: usize,
        pid: Option<u32>,
    },
    OutputDeviceChanged(String),
    OutputDeviceRemoved(String),
    WillSleep,
    DidWake,
    /// The tap/stream became invalid (the app being tapped quit, device vanished).
    Invalidated,
    PermissionChanged(TccStatus),
}

pub trait MacApi {
    fn version(&self) -> MacVersion;
    fn sck_available(&self) -> bool;
    fn virtual_driver_installed(&self) -> bool;
    fn tcc_status(&self) -> TccStatus;
    fn output_devices(&self) -> Vec<SourceInfo>;
    /// Create an aggregate device + tap. `excluded_pids` must be honoured by `ProcessTap`.
    fn create_capture(
        &mut self,
        strategy: Strategy,
        device: Option<&str>,
        excluded_pids: &[u32],
    ) -> Result<(), CaptureError>;
    /// Must always be safe to call, including after a failed create.
    fn destroy_capture(&mut self);
    fn poll(&mut self) -> Vec<MacEvent>;
    fn device_latency_ms(&self) -> f64;
}

pub struct MacBackend<A: MacApi> {
    api: A,
    active: bool,
    strategy: Option<Strategy>,
}

impl<A: MacApi> MacBackend<A> {
    pub fn new(api: A) -> Self {
        Self {
            api,
            active: false,
            strategy: None,
        }
    }
    pub fn api(&self) -> &A {
        &self.api
    }
    pub fn api_mut(&mut self) -> &mut A {
        &mut self.api
    }
    pub fn strategy(&self) -> Option<Strategy> {
        self.strategy
    }

    fn teardown(&mut self) {
        if std::mem::take(&mut self.active) {
            self.api.destroy_capture();
        }
    }
}

impl<A: MacApi> CaptureBackend for MacBackend<A> {
    fn list_sources(&self) -> Vec<SourceInfo> {
        self.api.output_devices()
    }

    fn permission(&self) -> PermissionState {
        match self.api.tcc_status() {
            TccStatus::Authorized => PermissionState::Granted,
            TccStatus::Denied => PermissionState::Denied,
            TccStatus::NotDetermined => PermissionState::NotDetermined,
        }
    }

    fn start(&mut self, p: &StartParams, _now_ms: f64) -> Result<(), CaptureError> {
        self.teardown();
        let v = self.api.version();
        let Some(strategy) = choose_strategy(
            v,
            self.api.virtual_driver_installed(),
            self.api.sck_available(),
        ) else {
            return Err(CaptureError::Unsupported(if v.major < 13 {
                format!(
                    "macOS {}.{} is not supported; Swarm Speaker needs macOS 13 or later",
                    v.major, v.minor
                )
            } else {
                "System audio capture needs macOS 14.2 or later: the macOS 13 fallbacks (ScreenCaptureKit, BlackHole) are not implemented yet, so update macOS to capture system audio".to_string()
            }));
        };
        self.strategy = Some(strategy);
        let excluded: Vec<u32> = if p.exclude_own {
            vec![p.own_pid]
        } else {
            vec![]
        };
        // The aggregate device is created before the tap can fail, so always tear down on error.
        self.active = true;
        if let Err(e) = self
            .api
            .create_capture(strategy, p.device.as_deref(), &excluded)
        {
            self.teardown();
            return Err(e);
        }
        Ok(())
    }

    fn stop(&mut self) {
        self.teardown();
    }

    fn poll(&mut self, _now_ms: f64) -> Vec<BackendEvent> {
        self.api
            .poll()
            .into_iter()
            .filter_map(|e| match e {
                MacEvent::Buffer {
                    host_ms,
                    data,
                    rate,
                    channels,
                    pid,
                } => Some(BackendEvent::Buffer(RawBuffer {
                    host_ms,
                    data,
                    rate,
                    channels,
                    origin: pid.map_or(Origin::System, Origin::Process),
                })),
                MacEvent::OutputDeviceChanged(d) => Some(BackendEvent::DefaultChanged(d)),
                MacEvent::OutputDeviceRemoved(d) => Some(BackendEvent::Removed(d)),
                MacEvent::PermissionChanged(t) => Some(BackendEvent::PermissionChanged(match t {
                    TccStatus::Authorized => PermissionState::Granted,
                    TccStatus::Denied => PermissionState::Denied,
                    TccStatus::NotDetermined => PermissionState::NotDetermined,
                })),
                MacEvent::WillSleep => None,
                MacEvent::DidWake => Some(BackendEvent::Error(
                    "woke from sleep; restarting capture".into(),
                )),
                MacEvent::Invalidated => Some(BackendEvent::Error(
                    "capture tap invalidated; restarting".into(),
                )),
            })
            .collect()
    }

    fn device_latency_ms(&self) -> f64 {
        self.api.device_latency_ms()
    }
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;

    pub struct MockMac {
        pub version: MacVersion,
        pub sck: bool,
        pub driver: bool,
        pub tcc: TccStatus,
        pub created: Vec<(Strategy, Option<String>, Vec<u32>)>,
        pub destroyed: usize,
        pub live: usize,
        pub fail_create: Option<CaptureError>,
        pub events: Vec<MacEvent>,
    }

    impl MockMac {
        pub fn new(major: u32, minor: u32) -> Self {
            Self {
                version: MacVersion { major, minor },
                sck: true,
                driver: false,
                tcc: TccStatus::Authorized,
                created: vec![],
                destroyed: 0,
                live: 0,
                fail_create: None,
                events: vec![],
            }
        }
    }

    impl MacApi for MockMac {
        fn version(&self) -> MacVersion {
            self.version
        }
        fn sck_available(&self) -> bool {
            self.sck
        }
        fn virtual_driver_installed(&self) -> bool {
            self.driver
        }
        fn tcc_status(&self) -> TccStatus {
            self.tcc
        }
        fn output_devices(&self) -> Vec<SourceInfo> {
            vec![SourceInfo {
                id: "BuiltInSpeakers".into(),
                name: "MacBook Speakers".into(),
                is_default: true,
            }]
        }
        fn create_capture(
            &mut self,
            s: Strategy,
            d: Option<&str>,
            ex: &[u32],
        ) -> Result<(), CaptureError> {
            self.created.push((s, d.map(str::to_string), ex.to_vec()));
            self.live += 1; // aggregate device exists even if the tap then fails
            match self.fail_create.clone() {
                Some(e) => Err(e),
                None => Ok(()),
            }
        }
        fn destroy_capture(&mut self) {
            if self.live > 0 {
                self.live -= 1;
                self.destroyed += 1;
            }
        }
        fn poll(&mut self) -> Vec<MacEvent> {
            std::mem::take(&mut self.events)
        }
        fn device_latency_ms(&self) -> f64 {
            10.0
        }
    }

    fn params() -> StartParams {
        StartParams {
            device: None,
            exclude_own: true,
            own_pid: 4242,
        }
    }

    #[test]
    fn strategy_by_os_version() {
        let v = |major, minor| MacVersion { major, minor };
        assert_eq!(
            choose_strategy(v(15, 0), false, true),
            Some(Strategy::ProcessTap)
        );
        assert_eq!(
            choose_strategy(v(14, 2), false, true),
            Some(Strategy::ProcessTap)
        );
        assert_eq!(
            choose_strategy(v(14, 1), false, true),
            Some(Strategy::ScreenCaptureKit)
        );
        assert_eq!(
            choose_strategy(v(13, 0), false, true),
            Some(Strategy::ScreenCaptureKit)
        );
        assert_eq!(
            choose_strategy(v(12, 6), true, true),
            None,
            "macOS 12 is below the NFR minimum"
        );
    }

    #[test]
    fn macos_13_falls_back_to_a_virtual_driver_when_sck_is_unavailable() {
        let v = MacVersion {
            major: 13,
            minor: 3,
        };
        assert_eq!(
            choose_strategy(v, true, false),
            Some(Strategy::VirtualDevice)
        );
        assert_eq!(choose_strategy(v, false, false), None);
    }

    #[test]
    fn process_tap_excludes_our_own_pid() {
        let mut b = MacBackend::new(MockMac::new(14, 4));
        b.start(&params(), 0.0).unwrap();
        let (s, dev, ex) = b.api().created.last().unwrap().clone();
        assert_eq!(s, Strategy::ProcessTap);
        assert_eq!(dev, None);
        assert_eq!(ex, vec![4242]);
    }

    #[test]
    fn exclusion_can_be_disabled() {
        let mut b = MacBackend::new(MockMac::new(14, 4));
        b.start(
            &StartParams {
                exclude_own: false,
                ..params()
            },
            0.0,
        )
        .unwrap();
        assert!(b.api().created[0].2.is_empty());
    }

    #[test]
    fn macos_13_uses_screencapturekit_and_still_reports_origins_for_session_filtering() {
        let mut m = MockMac::new(13, 2);
        m.events.push(MacEvent::Buffer {
            host_ms: 5.0,
            data: vec![0.1; 960],
            rate: 48_000,
            channels: 2,
            pid: Some(4242),
        });
        let mut b = MacBackend::new(m);
        b.start(&params(), 0.0).unwrap();
        assert_eq!(b.api().created[0].0, Strategy::ScreenCaptureKit);
        match &b.poll(10.0)[0] {
            BackendEvent::Buffer(RawBuffer { origin, .. }) => {
                assert_eq!(*origin, Origin::Process(4242))
            }
            e => panic!("{e:?}"),
        }
    }

    #[test]
    fn unsupported_os_is_a_clear_error_not_a_panic() {
        let mut b = MacBackend::new(MockMac::new(12, 0));
        match b.start(&params(), 0.0) {
            Err(CaptureError::Unsupported(m)) => assert!(m.contains("macOS 13"), "{m}"),
            r => panic!("{r:?}"),
        }
    }

    #[test]
    fn no_driver_and_no_sck_on_13_says_which_macos_is_needed_instead_of_a_dead_end_install() {
        let mut m = MockMac::new(13, 0);
        m.sck = false;
        let mut b = MacBackend::new(m);
        match b.start(&params(), 0.0) {
            Err(CaptureError::Unsupported(msg)) => assert!(
                msg.contains("14.2") && !msg.contains("install BlackHole"),
                "{msg}"
            ),
            r => panic!("{r:?}"),
        }
    }

    #[test]
    fn tcc_status_maps_to_permission_state() {
        for (tcc, want) in [
            (TccStatus::Authorized, PermissionState::Granted),
            (TccStatus::Denied, PermissionState::Denied),
            (TccStatus::NotDetermined, PermissionState::NotDetermined),
        ] {
            let mut m = MockMac::new(14, 4);
            m.tcc = tcc;
            assert_eq!(MacBackend::new(m).permission(), want);
        }
    }

    #[test]
    fn a_failed_create_never_leaks_the_aggregate_device() {
        let mut m = MockMac::new(14, 4);
        m.fail_create = Some(CaptureError::Backend("tap failed".into()));
        let mut b = MacBackend::new(m);
        assert!(b.start(&params(), 0.0).is_err());
        assert_eq!(b.api().live, 0, "aggregate device leaked");
        assert_eq!(b.api().destroyed, 1);
    }

    #[test]
    fn denied_create_reports_permission_denied() {
        let mut m = MockMac::new(14, 4);
        m.fail_create = Some(CaptureError::PermissionDenied);
        let mut b = MacBackend::new(m);
        assert_eq!(b.start(&params(), 0.0), Err(CaptureError::PermissionDenied));
        assert_eq!(b.api().live, 0);
    }

    #[test]
    fn restart_and_stop_destroy_exactly_what_they_created() {
        let mut b = MacBackend::new(MockMac::new(14, 4));
        b.start(&params(), 0.0).unwrap();
        b.start(
            &StartParams {
                device: Some("USB".into()),
                ..params()
            },
            1.0,
        )
        .unwrap();
        assert_eq!(b.api().live, 1);
        b.stop();
        b.stop(); // idempotent
        assert_eq!(b.api().live, 0);
        assert_eq!(b.api().created.len(), 2);
    }

    #[test]
    fn device_change_removal_and_permission_events_translate() {
        let mut m = MockMac::new(14, 4);
        m.events = vec![
            MacEvent::OutputDeviceChanged("AirPods".into()),
            MacEvent::OutputDeviceRemoved("AirPods".into()),
            MacEvent::PermissionChanged(TccStatus::Denied),
        ];
        let mut b = MacBackend::new(m);
        b.start(&params(), 0.0).unwrap();
        let ev = b.poll(1.0);
        assert!(ev.contains(&BackendEvent::DefaultChanged("AirPods".into())));
        assert!(ev.contains(&BackendEvent::Removed("AirPods".into())));
        assert!(ev.contains(&BackendEvent::PermissionChanged(PermissionState::Denied)));
    }

    #[test]
    fn sleep_wake_and_invalidated_taps_trigger_a_restart_via_error_events() {
        let mut m = MockMac::new(14, 4);
        m.events = vec![
            MacEvent::WillSleep,
            MacEvent::DidWake,
            MacEvent::Invalidated,
        ];
        let mut b = MacBackend::new(m);
        b.start(&params(), 0.0).unwrap();
        let ev = b.poll(1.0);
        let errors = ev
            .iter()
            .filter(|e| matches!(e, BackendEvent::Error(_)))
            .count();
        assert_eq!(
            errors, 2,
            "wake and invalidation each request a restart; sleep alone does not: {ev:?}"
        );
    }

    #[test]
    fn buffers_keep_their_native_format_and_host_time() {
        let mut m = MockMac::new(14, 4);
        m.events = vec![MacEvent::Buffer {
            host_ms: 12.5,
            data: vec![0.2; 96],
            rate: 44_100,
            channels: 2,
            pid: None,
        }];
        let mut b = MacBackend::new(m);
        b.start(&params(), 0.0).unwrap();
        match &b.poll(13.0)[..] {
            [BackendEvent::Started, BackendEvent::Buffer(r)] | [BackendEvent::Buffer(r)] => {
                assert_eq!((r.rate, r.channels, r.host_ms), (44_100, 2, 12.5));
                assert_eq!(r.origin, Origin::System);
            }
            e => panic!("{e:?}"),
        }
    }

    #[test]
    fn sources_come_from_the_api() {
        assert_eq!(MacBackend::new(MockMac::new(14, 4)).list_sources().len(), 1);
    }
}
