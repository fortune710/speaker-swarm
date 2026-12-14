//! Windows WASAPI-loopback adapter logic (DEF-219). Pure Rust over [`WinApi`]
//! so it is tested on every runner; the real COM implementation is validated on
//! Windows 10/11 hardware (docs/capture-acceptance.md).

use crate::backend::{BackendEvent, CaptureBackend, RawBuffer, SourceInfo, StartParams};
use crate::exclusion::Origin;
use crate::permission::PermissionState;
use crate::CaptureError;

/// Process-loopback exclusion (`AUDIOCLIENT_ACTIVATION_TYPE_PROCESS_LOOPBACK`) needs Windows 10 2004.
pub const PROCESS_LOOPBACK_MIN_BUILD: u32 = 19_041;
/// Windows 10 RTM; older builds are out of scope.
pub const MIN_BUILD: u32 = 10_240;

#[derive(Debug, Clone, PartialEq)]
pub enum WinError {
    /// The endpoint is in exclusive mode; loopback cannot capture it.
    ExclusiveMode,
    DeviceInvalidated,
    AccessDenied,
    Other(String),
}

#[derive(Debug, Clone, PartialEq)]
pub enum WinEvent {
    Packet {
        host_ms: f64,
        data: Vec<f32>,
        rate: u32,
        channels: usize,
    },
    DefaultRenderChanged(String),
    FormatChanged {
        rate: u32,
        channels: usize,
    },
    EndpointInvalidated(String),
    AudioServiceRestarted,
}

/// HRESULTs from the Audio Client APIs that need a specific reaction. Pure so the
/// mapping is tested on every OS (the WASAPI adapter asserts these against the SDK).
pub const AUDCLNT_E_DEVICE_INVALIDATED: i32 = 0x8889_0004u32 as i32;
pub const AUDCLNT_E_DEVICE_IN_USE: i32 = 0x8889_000Au32 as i32;
pub const AUDCLNT_E_EXCLUSIVE_MODE_ONLY: i32 = 0x8889_0012u32 as i32;
pub const E_ACCESSDENIED: i32 = 0x8007_0005u32 as i32;

pub fn classify_hresult(code: i32) -> Option<WinError> {
    match code {
        AUDCLNT_E_DEVICE_IN_USE | AUDCLNT_E_EXCLUSIVE_MODE_ONLY => Some(WinError::ExclusiveMode),
        AUDCLNT_E_DEVICE_INVALIDATED => Some(WinError::DeviceInvalidated),
        E_ACCESSDENIED => Some(WinError::AccessDenied),
        _ => None,
    }
}

pub trait WinApi {
    fn build_number(&self) -> u32;
    /// COM must be initialised once per capture thread.
    fn init_com(&mut self) -> Result<(), WinError>;
    fn uninit_com(&mut self);
    fn endpoints(&self) -> Vec<SourceInfo>;
    fn default_endpoint(&self) -> Option<String>;
    fn open_loopback(&mut self, endpoint: &str, exclude_pid: Option<u32>) -> Result<(), WinError>;
    fn close_loopback(&mut self);
    fn poll(&mut self) -> Vec<WinEvent>;
    fn device_latency_ms(&self) -> f64;
}

pub struct WinBackend<A: WinApi> {
    api: A,
    com: bool,
    open: bool,
    /// Delivered once by the next `poll` after a start that had to degrade.
    warning: Option<String>,
}

impl<A: WinApi> WinBackend<A> {
    pub fn new(api: A) -> Self {
        Self {
            api,
            com: false,
            open: false,
            warning: None,
        }
    }
    pub fn api(&self) -> &A {
        &self.api
    }
    pub fn api_mut(&mut self) -> &mut A {
        &mut self.api
    }
    /// Whether our own output can be excluded at the API level on this build.
    pub fn exclusion_supported(&self) -> bool {
        self.api.build_number() >= PROCESS_LOOPBACK_MIN_BUILD
    }
    /// Release COM; call when the capture thread ends.
    pub fn shutdown(&mut self) {
        self.stop();
        if std::mem::take(&mut self.com) {
            self.api.uninit_com();
        }
    }
}

impl<A: WinApi> CaptureBackend for WinBackend<A> {
    fn list_sources(&self) -> Vec<SourceInfo> {
        self.api.endpoints()
    }

    /// Loopback capture needs no OS permission on Windows.
    fn permission(&self) -> PermissionState {
        PermissionState::Granted
    }

    fn start(&mut self, p: &StartParams, _now_ms: f64) -> Result<(), CaptureError> {
        if self.api.build_number() < MIN_BUILD {
            return Err(CaptureError::Unsupported(
                "Windows 10 or later is required".into(),
            ));
        }
        self.stop();
        if !self.com {
            self.api
                .init_com()
                .map_err(|e| CaptureError::Backend(format!("COM init failed: {e:?}")))?;
            self.com = true;
        }
        let endpoint = p
            .device
            .clone()
            .or_else(|| self.api.default_endpoint())
            .ok_or(CaptureError::NoDevice)?;
        let exclude = (p.exclude_own && self.exclusion_supported()).then_some(p.own_pid);
        self.warning = (p.exclude_own && exclude.is_none()).then(|| {
            format!(
                "This version of Windows (build {}) can't exclude Swarm Speaker's own audio from capture; \
                 use headphones or a separate output device to avoid a feedback loop. \
                 Windows 10 version 2004 (build {PROCESS_LOOPBACK_MIN_BUILD}) or later supports exclusion.",
                self.api.build_number()
            )
        });
        match self.api.open_loopback(&endpoint, exclude) {
            Ok(()) => {
                self.open = true;
                Ok(())
            }
            Err(WinError::ExclusiveMode) => Err(CaptureError::Backend(
                "this output device is in exclusive mode and cannot be captured; in Sound settings → Device properties → Advanced, untick \"Allow applications to take exclusive control\" (or close the app holding it)".into(),
            )),
            Err(WinError::AccessDenied) => Err(CaptureError::PermissionDenied),
            Err(WinError::DeviceInvalidated) => Err(CaptureError::NoDevice),
            Err(WinError::Other(m)) => Err(CaptureError::Backend(m)),
        }
    }

    fn stop(&mut self) {
        if std::mem::take(&mut self.open) {
            self.api.close_loopback();
        }
    }

    fn poll(&mut self, _now_ms: f64) -> Vec<BackendEvent> {
        let warning = self.warning.take().map(BackendEvent::Warning);
        warning
            .into_iter()
            .chain(self.api.poll().into_iter().map(|e| match e {
                WinEvent::Packet {
                    host_ms,
                    data,
                    rate,
                    channels,
                } => BackendEvent::Buffer(RawBuffer {
                    host_ms,
                    data,
                    rate,
                    channels,
                    origin: Origin::System,
                }),
                WinEvent::DefaultRenderChanged(d) => BackendEvent::DefaultChanged(d),
                WinEvent::FormatChanged { rate, channels } => {
                    BackendEvent::FormatChanged { rate, channels }
                }
                WinEvent::EndpointInvalidated(d) => BackendEvent::Removed(d),
                WinEvent::AudioServiceRestarted => {
                    BackendEvent::Error("Windows audio service restarted".into())
                }
            }))
            .collect()
    }

    fn device_latency_ms(&self) -> f64 {
        self.api.device_latency_ms()
    }
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;

    pub struct MockWin {
        pub build: u32,
        pub com_depth: i32,
        pub opened: Vec<(String, Option<u32>)>,
        pub open_live: usize,
        pub fail_open: Option<WinError>,
        pub events: Vec<WinEvent>,
        pub default: Option<String>,
    }

    impl MockWin {
        pub fn new(build: u32) -> Self {
            Self {
                build,
                com_depth: 0,
                opened: vec![],
                open_live: 0,
                fail_open: None,
                events: vec![],
                default: Some("spk".into()),
            }
        }
    }

    impl WinApi for MockWin {
        fn build_number(&self) -> u32 {
            self.build
        }
        fn init_com(&mut self) -> Result<(), WinError> {
            self.com_depth += 1;
            Ok(())
        }
        fn uninit_com(&mut self) {
            self.com_depth -= 1;
        }
        fn endpoints(&self) -> Vec<SourceInfo> {
            vec![
                SourceInfo {
                    id: "spk".into(),
                    name: "Speakers".into(),
                    is_default: true,
                },
                SourceInfo {
                    id: "hp".into(),
                    name: "Headphones".into(),
                    is_default: false,
                },
            ]
        }
        fn default_endpoint(&self) -> Option<String> {
            self.default.clone()
        }
        fn open_loopback(&mut self, e: &str, ex: Option<u32>) -> Result<(), WinError> {
            self.opened.push((e.to_string(), ex));
            match self.fail_open.clone() {
                Some(err) => Err(err),
                None => {
                    self.open_live += 1;
                    Ok(())
                }
            }
        }
        fn close_loopback(&mut self) {
            self.open_live = self.open_live.saturating_sub(1);
        }
        fn poll(&mut self) -> Vec<WinEvent> {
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
    fn captures_the_default_render_endpoint_in_shared_mode() {
        let mut b = WinBackend::new(MockWin::new(22_631));
        b.start(&params(), 0.0).unwrap();
        assert_eq!(b.api().opened, vec![("spk".to_string(), Some(4242))]);
    }

    #[test]
    fn a_selected_endpoint_wins_over_the_default() {
        let mut b = WinBackend::new(MockWin::new(22_631));
        b.start(
            &StartParams {
                device: Some("hp".into()),
                ..params()
            },
            0.0,
        )
        .unwrap();
        assert_eq!(b.api().opened[0].0, "hp");
    }

    #[test]
    fn windows_10_2004_and_later_exclude_our_process_older_builds_report_the_limitation() {
        for (build, ok) in [
            (19_041, true),
            (19_045, true),
            (22_631, true),
            (18_363, false),
            (10_240, false),
        ] {
            let mut b = WinBackend::new(MockWin::new(build));
            assert_eq!(b.exclusion_supported(), ok, "build {build}");
            b.start(&params(), 0.0).unwrap();
            assert_eq!(b.api().opened[0].1.is_some(), ok, "build {build}");
        }
    }

    #[test]
    fn exclusion_off_never_passes_a_pid() {
        let mut b = WinBackend::new(MockWin::new(22_631));
        b.start(
            &StartParams {
                exclude_own: false,
                ..params()
            },
            0.0,
        )
        .unwrap();
        assert_eq!(b.api().opened[0].1, None);
    }

    #[test]
    fn builds_before_windows_10_are_unsupported() {
        let mut b = WinBackend::new(MockWin::new(9_600));
        assert!(matches!(
            b.start(&params(), 0.0),
            Err(CaptureError::Unsupported(_))
        ));
        assert!(b.api().opened.is_empty());
    }

    #[test]
    fn exclusive_mode_is_a_clear_actionable_error() {
        let mut m = MockWin::new(22_631);
        m.fail_open = Some(WinError::ExclusiveMode);
        let mut b = WinBackend::new(m);
        match b.start(&params(), 0.0) {
            Err(CaptureError::Backend(msg)) => {
                assert!(msg.to_lowercase().contains("exclusive"), "{msg}");
                assert!(
                    msg.contains("Allow applications to take exclusive control"),
                    "{msg}"
                );
            }
            r => panic!("{r:?}"),
        }
    }

    #[test]
    fn error_mapping() {
        for (e, want) in [
            (WinError::AccessDenied, CaptureError::PermissionDenied),
            (WinError::DeviceInvalidated, CaptureError::NoDevice),
        ] {
            let mut m = MockWin::new(22_631);
            m.fail_open = Some(e);
            assert_eq!(WinBackend::new(m).start(&params(), 0.0), Err(want));
        }
    }

    #[test]
    fn no_default_endpoint_and_no_selection_is_no_device() {
        let mut m = MockWin::new(22_631);
        m.default = None;
        assert_eq!(
            WinBackend::new(m).start(&params(), 0.0),
            Err(CaptureError::NoDevice)
        );
    }

    #[test]
    fn com_is_initialised_once_and_released_on_shutdown() {
        let mut b = WinBackend::new(MockWin::new(22_631));
        b.start(&params(), 0.0).unwrap();
        b.start(&params(), 1.0).unwrap(); // restart on the same thread
        assert_eq!(b.api().com_depth, 1);
        b.stop();
        assert_eq!(b.api().com_depth, 1, "stop keeps COM for a quick restart");
        b.shutdown();
        b.shutdown();
        assert_eq!(b.api().com_depth, 0);
    }

    #[test]
    fn restart_closes_the_previous_loopback_first() {
        let mut b = WinBackend::new(MockWin::new(22_631));
        b.start(&params(), 0.0).unwrap();
        b.start(&params(), 1.0).unwrap();
        assert_eq!(b.api().open_live, 1);
        b.stop();
        assert_eq!(b.api().open_live, 0);
    }

    #[test]
    fn events_translate_including_bluetooth_hfp_mono_16k() {
        let mut m = MockWin::new(22_631);
        m.events = vec![
            WinEvent::Packet {
                host_ms: 1.0,
                data: vec![0.1; 160],
                rate: 16_000,
                channels: 1,
            },
            WinEvent::DefaultRenderChanged("hp".into()),
            WinEvent::FormatChanged {
                rate: 44_100,
                channels: 6,
            },
            WinEvent::EndpointInvalidated("spk".into()),
            WinEvent::AudioServiceRestarted,
        ];
        let mut b = WinBackend::new(m);
        b.start(&params(), 0.0).unwrap();
        let ev = b.poll(2.0);
        assert!(ev.iter().any(|e| matches!(
            e,
            BackendEvent::Buffer(RawBuffer {
                rate: 16_000,
                channels: 1,
                origin: Origin::System,
                ..
            })
        )));
        assert!(ev.contains(&BackendEvent::DefaultChanged("hp".into())));
        assert!(ev.contains(&BackendEvent::FormatChanged {
            rate: 44_100,
            channels: 6
        }));
        assert!(ev.contains(&BackendEvent::Removed("spk".into())));
        assert!(
            ev.iter().any(|e| matches!(e, BackendEvent::Error(_))),
            "audio service restart must trigger a restart"
        );
    }

    #[test]
    fn permission_is_always_granted_on_windows_and_sources_come_from_the_api() {
        let b = WinBackend::new(MockWin::new(22_631));
        assert_eq!(b.permission(), PermissionState::Granted);
        assert_eq!(b.list_sources().len(), 2);
        assert_eq!(b.device_latency_ms(), 10.0);
    }

    #[test]
    fn hresults_map_to_the_right_errors() {
        // AUDCLNT_E_EXCLUSIVE_MODE_ONLY is 0x88890012; 0x88890009 is AUDCLNT_E_INVALID_SIZE
        assert_eq!(
            classify_hresult(0x8889_0012u32 as i32),
            Some(WinError::ExclusiveMode)
        );
        assert_eq!(
            classify_hresult(0x8889_000Au32 as i32),
            Some(WinError::ExclusiveMode)
        ); // device in use
        assert_eq!(classify_hresult(0x8889_0009u32 as i32), None);
        assert_eq!(
            classify_hresult(0x8889_0004u32 as i32),
            Some(WinError::DeviceInvalidated)
        );
        assert_eq!(
            classify_hresult(0x8007_0005u32 as i32),
            Some(WinError::AccessDenied)
        );
        assert_eq!(classify_hresult(0), None);
    }

    #[test]
    fn when_own_output_cannot_be_excluded_the_user_is_told_once_and_capture_still_runs() {
        let mut b = WinBackend::new(MockWin::new(18_363));
        b.start(&params(), 0.0).unwrap();
        let warnings = |ev: &[BackendEvent]| {
            ev.iter()
                .filter(|e| matches!(e, BackendEvent::Warning(m) if m.contains("19041") || m.to_lowercase().contains("own")))
                .count()
        };
        assert_eq!(warnings(&b.poll(1.0)), 1);
        assert_eq!(
            warnings(&b.poll(2.0)),
            0,
            "reported once per start, not every poll"
        );
        // supported builds and exclusion-off sessions have nothing to warn about
        let mut ok = WinBackend::new(MockWin::new(22_631));
        ok.start(&params(), 0.0).unwrap();
        assert_eq!(warnings(&ok.poll(1.0)), 0);
        let mut off = WinBackend::new(MockWin::new(18_363));
        off.start(
            &StartParams {
                exclude_own: false,
                ..params()
            },
            0.0,
        )
        .unwrap();
        assert_eq!(warnings(&off.poll(1.0)), 0);
    }
}
