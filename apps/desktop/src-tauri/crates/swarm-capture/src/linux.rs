//! Linux PipeWire / PulseAudio monitor-source adapter logic (DEF-220). Pure
//! Rust over [`LinuxApi`]; the real libpipewire/libpulse bindings are validated
//! on Ubuntu LTS, Fedora and a PulseAudio-only VM (docs/capture-acceptance.md).

use crate::backend::{BackendEvent, CaptureBackend, RawBuffer, SourceInfo, StartParams};
use crate::exclusion::{ExclusionPolicy, Origin};
use crate::permission::PermissionState;
use crate::CaptureError;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Server {
    PipeWire,
    PulseAudio,
}

#[derive(Debug, Clone, PartialEq)]
pub enum LinuxError {
    /// Sandboxed (Flatpak/Snap) and the audio portal refused.
    PortalDenied,
    Other(String),
}

#[derive(Debug, Clone, PartialEq)]
pub enum LinuxEvent {
    Buffer {
        host_ms: f64,
        data: Vec<f32>,
        rate: u32,
        channels: usize,
        source: String,
    },
    SourceAdded(String),
    SourceRemoved(String),
    DefaultSinkChanged(String),
    DaemonRestarted,
    FormatChanged {
        rate: u32,
        channels: usize,
    },
}

pub trait LinuxApi {
    fn has_pipewire(&self) -> bool;
    fn has_pulse(&self) -> bool;
    fn runtime_dir_set(&self) -> bool;
    /// Monitor sources only (one per sink).
    fn monitor_sources(&self) -> Vec<SourceInfo>;
    fn open_monitor(&mut self, server: Server, source: &str) -> Result<(), LinuxError>;
    fn close(&mut self);
    fn poll(&mut self) -> Vec<LinuxEvent>;
    fn device_latency_ms(&self) -> f64;
    /// The session ended: stop watching for source changes. (`close` alone must keep
    /// watching, so a monitor that returns after removal can restart capture.)
    fn stop_watching(&mut self) {}
}

pub struct LinuxBackend<A: LinuxApi> {
    api: A,
    exclusion: ExclusionPolicy,
    server: Option<Server>,
    open: bool,
    /// The monitor we successfully opened; only its removal stops capture.
    captured: Option<String>,
}

impl<A: LinuxApi> LinuxBackend<A> {
    /// `exclusion` names monitors that carry only our own output (never offered, never captured).
    pub fn new(api: A, exclusion: ExclusionPolicy) -> Self {
        Self {
            api,
            exclusion,
            server: None,
            open: false,
            captured: None,
        }
    }
    pub fn api(&self) -> &A {
        &self.api
    }
    pub fn api_mut(&mut self) -> &mut A {
        &mut self.api
    }
    pub fn server(&self) -> Option<Server> {
        self.server
    }
}

impl<A: LinuxApi> CaptureBackend for LinuxBackend<A> {
    fn list_sources(&self) -> Vec<SourceInfo> {
        self.api
            .monitor_sources()
            .into_iter()
            .filter(|s| self.exclusion.allows(&Origin::Endpoint(s.id.clone())))
            .collect()
    }

    /// Native sessions need no permission; sandbox portal refusals surface from `start`.
    fn permission(&self) -> PermissionState {
        PermissionState::Granted
    }

    fn start(&mut self, p: &StartParams, _now_ms: f64) -> Result<(), CaptureError> {
        if !self.api.runtime_dir_set() {
            return Err(CaptureError::Unsupported(
                "XDG_RUNTIME_DIR is not set, so the sound server socket cannot be found".into(),
            ));
        }
        let server = if self.api.has_pipewire() {
            Server::PipeWire
        } else if self.api.has_pulse() {
            Server::PulseAudio
        } else {
            return Err(CaptureError::Unsupported(
                "no PipeWire or PulseAudio sound server found; install PipeWire (or pulseaudio) and log in to a desktop session".into(),
            ));
        };
        let source = match &p.device {
            Some(id) => {
                if !self.exclusion.allows(&Origin::Endpoint(id.clone())) {
                    return Err(CaptureError::Backend(format!(
                        "{id} carries Swarm Speaker's own output; capturing it would create a feedback loop"
                    )));
                }
                // Only output monitors are system audio: an input device id would record a
                // microphone, and an unknown id must fail instead of capturing something else.
                if !self.list_sources().iter().any(|s| &s.id == id) {
                    return Err(CaptureError::Backend(format!(
                        "{id} is not an available output monitor"
                    )));
                }
                id.clone()
            }
            None => {
                let sources = self.list_sources();
                sources
                    .iter()
                    .find(|s| s.is_default)
                    .or(sources.first())
                    .map(|s| s.id.clone())
                    .ok_or(CaptureError::NoDevice)?
            }
        };
        if std::mem::take(&mut self.open) {
            self.api.close();
        }
        self.captured = None;
        match self.api.open_monitor(server, &source) {
            Ok(()) => {
                self.server = Some(server);
                self.open = true;
                self.captured = Some(source);
                Ok(())
            }
            Err(LinuxError::PortalDenied) => Err(CaptureError::PermissionDenied),
            Err(LinuxError::Other(m)) => Err(CaptureError::Backend(m)),
        }
    }

    fn stop(&mut self) {
        if std::mem::take(&mut self.open) {
            self.api.close();
        }
        self.captured = None;
    }

    fn poll(&mut self, _now_ms: f64) -> Vec<BackendEvent> {
        let captured = self.captured.clone();
        self.api
            .poll()
            .into_iter()
            .filter_map(|e| {
                Some(match e {
                    LinuxEvent::Buffer {
                        host_ms,
                        data,
                        rate,
                        channels,
                        source,
                    } => BackendEvent::Buffer(RawBuffer {
                        host_ms,
                        data,
                        rate,
                        channels,
                        origin: Origin::Endpoint(source),
                    }),
                    LinuxEvent::SourceAdded(s) => BackendEvent::Added(s),
                    // An unused monitor disappearing is not a loss of the captured one.
                    LinuxEvent::SourceRemoved(s) => {
                        if captured.as_deref() != Some(s.as_str()) {
                            return None;
                        }
                        BackendEvent::Removed(s)
                    }
                    LinuxEvent::DefaultSinkChanged(s) => BackendEvent::DefaultChanged(s),
                    LinuxEvent::DaemonRestarted => {
                        BackendEvent::Error("sound server restarted; restarting capture".into())
                    }
                    LinuxEvent::FormatChanged { rate, channels } => {
                        BackendEvent::FormatChanged { rate, channels }
                    }
                })
            })
            .collect()
    }

    fn device_latency_ms(&self) -> f64 {
        self.api.device_latency_ms()
    }

    fn release(&mut self) {
        self.api.stop_watching();
    }
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;

    pub struct MockLinux {
        pub pw: bool,
        pub pulse: bool,
        pub runtime: bool,
        pub opened: Vec<(Server, String)>,
        pub closed: usize,
        pub fail_open: Option<LinuxError>,
        pub events: Vec<LinuxEvent>,
    }

    impl MockLinux {
        pub fn new(pw: bool, pulse: bool) -> Self {
            Self {
                pw,
                pulse,
                runtime: true,
                opened: vec![],
                closed: 0,
                fail_open: None,
                events: vec![],
            }
        }
    }

    impl LinuxApi for MockLinux {
        fn has_pipewire(&self) -> bool {
            self.pw
        }
        fn has_pulse(&self) -> bool {
            self.pulse
        }
        fn runtime_dir_set(&self) -> bool {
            self.runtime
        }
        fn monitor_sources(&self) -> Vec<SourceInfo> {
            vec![
                SourceInfo {
                    id: "alsa_output.pci.monitor".into(),
                    name: "Built-in Audio".into(),
                    is_default: true,
                },
                SourceInfo {
                    id: "hdmi.monitor".into(),
                    name: "HDMI".into(),
                    is_default: false,
                },
                SourceInfo {
                    id: "swarm-sink.monitor".into(),
                    name: "Swarm output".into(),
                    is_default: false,
                },
            ]
        }
        fn open_monitor(&mut self, s: Server, src: &str) -> Result<(), LinuxError> {
            self.opened.push((s, src.to_string()));
            match self.fail_open.clone() {
                Some(e) => Err(e),
                None => Ok(()),
            }
        }
        fn close(&mut self) {
            self.closed += 1;
        }
        fn poll(&mut self) -> Vec<LinuxEvent> {
            std::mem::take(&mut self.events)
        }
        fn device_latency_ms(&self) -> f64 {
            12.0
        }
    }

    fn policy() -> ExclusionPolicy {
        let mut p = ExclusionPolicy::new(4242);
        p.own_endpoints.push("swarm-sink.monitor".into());
        p
    }

    fn params() -> StartParams {
        StartParams {
            device: None,
            exclude_own: true,
            own_pid: 4242,
        }
    }

    fn backend(pw: bool, pulse: bool) -> LinuxBackend<MockLinux> {
        LinuxBackend::new(MockLinux::new(pw, pulse), policy())
    }

    #[test]
    fn pipewire_is_preferred_and_captures_the_default_monitor() {
        let mut b = backend(true, true);
        b.start(&params(), 0.0).unwrap();
        assert_eq!(
            b.api().opened,
            vec![(Server::PipeWire, "alsa_output.pci.monitor".to_string())]
        );
        assert_eq!(b.server(), Some(Server::PipeWire));
    }

    #[test]
    fn a_pulseaudio_only_system_falls_back_to_pulse() {
        let mut b = backend(false, true);
        b.start(&params(), 0.0).unwrap();
        assert_eq!(b.api().opened[0].0, Server::PulseAudio);
        assert_eq!(b.server(), Some(Server::PulseAudio));
    }

    #[test]
    fn no_sound_server_is_an_actionable_error() {
        let mut b = backend(false, false);
        match b.start(&params(), 0.0) {
            Err(CaptureError::Unsupported(m)) => {
                assert!(m.contains("PipeWire") && m.contains("PulseAudio"), "{m}")
            }
            r => panic!("{r:?}"),
        }
    }

    #[test]
    fn missing_xdg_runtime_dir_is_reported_not_a_hang() {
        let mut m = MockLinux::new(true, true);
        m.runtime = false;
        match LinuxBackend::new(m, policy()).start(&params(), 0.0) {
            Err(CaptureError::Unsupported(msg)) => {
                assert!(msg.contains("XDG_RUNTIME_DIR"), "{msg}")
            }
            r => panic!("{r:?}"),
        }
    }

    #[test]
    fn our_own_monitor_is_never_offered_and_cannot_be_selected() {
        let mut b = backend(true, true);
        let ids: Vec<String> = b.list_sources().into_iter().map(|s| s.id).collect();
        assert_eq!(ids, vec!["alsa_output.pci.monitor", "hdmi.monitor"]);
        match b.start(
            &StartParams {
                device: Some("swarm-sink.monitor".into()),
                ..params()
            },
            0.0,
        ) {
            Err(CaptureError::Backend(m)) => assert!(m.to_lowercase().contains("feedback"), "{m}"),
            r => panic!("{r:?}"),
        }
        assert!(b.api().opened.is_empty());
    }

    #[test]
    fn an_explicit_source_must_be_an_available_output_monitor() {
        let mut b = backend(true, true);
        for id in ["alsa_input.usb-mic.analog-stereo", "no-such.monitor"] {
            match b.start(
                &StartParams {
                    device: Some(id.into()),
                    ..params()
                },
                0.0,
            ) {
                Err(CaptureError::Backend(m)) => assert!(m.contains("not an available"), "{m}"),
                r => panic!("{id}: {r:?}"),
            }
        }
        assert!(b.api().opened.is_empty());
        // a real monitor and the follow-the-default request still work
        b.start(
            &StartParams {
                device: Some("hdmi.monitor".into()),
                ..params()
            },
            0.0,
        )
        .unwrap();
        b.start(&params(), 1.0).unwrap();
    }

    #[test]
    fn with_exclusion_off_every_monitor_is_available() {
        let mut p = policy();
        p.enabled = false;
        let b = LinuxBackend::new(MockLinux::new(true, true), p);
        assert_eq!(b.list_sources().len(), 3);
    }

    #[test]
    fn switching_source_closes_the_old_monitor_first() {
        let mut b = backend(true, true);
        b.start(&params(), 0.0).unwrap();
        b.start(
            &StartParams {
                device: Some("hdmi.monitor".into()),
                ..params()
            },
            1.0,
        )
        .unwrap();
        assert_eq!(b.api().closed, 1);
        assert_eq!(b.api().opened.last().unwrap().1, "hdmi.monitor");
    }

    #[test]
    fn portal_denial_maps_to_permission_denied() {
        let mut m = MockLinux::new(true, true);
        m.fail_open = Some(LinuxError::PortalDenied);
        assert_eq!(
            LinuxBackend::new(m, policy()).start(&params(), 0.0),
            Err(CaptureError::PermissionDenied)
        );
    }

    #[test]
    fn events_translate_including_5_1_sinks_and_daemon_restarts() {
        let mut m = MockLinux::new(true, true);
        m.events = vec![
            LinuxEvent::Buffer {
                host_ms: 3.0,
                data: vec![0.1; 576],
                rate: 48_000,
                channels: 6,
                source: "hdmi.monitor".into(),
            },
            LinuxEvent::DefaultSinkChanged("hdmi.monitor".into()),
            LinuxEvent::SourceRemoved("hdmi.monitor".into()),
            LinuxEvent::SourceAdded("usb.monitor".into()),
            LinuxEvent::FormatChanged {
                rate: 44_100,
                channels: 2,
            },
            LinuxEvent::DaemonRestarted,
        ];
        let mut b = LinuxBackend::new(m, policy());
        // capture the HDMI monitor, so its removal is a loss of the captured device
        b.start(
            &StartParams {
                device: Some("hdmi.monitor".into()),
                ..params()
            },
            0.0,
        )
        .unwrap();
        let ev = b.poll(4.0);
        assert!(ev.iter().any(|e| matches!(e, BackendEvent::Buffer(RawBuffer { channels: 6, origin: Origin::Endpoint(s), .. }) if s == "hdmi.monitor")));
        assert!(ev.contains(&BackendEvent::DefaultChanged("hdmi.monitor".into())));
        assert!(ev.contains(&BackendEvent::Removed("hdmi.monitor".into())));
        assert!(ev.contains(&BackendEvent::Added("usb.monitor".into())));
        assert!(ev.contains(&BackendEvent::FormatChanged {
            rate: 44_100,
            channels: 2
        }));
        assert!(ev
            .iter()
            .any(|e| matches!(e, BackendEvent::Error(m) if m.contains("restart"))));
    }

    #[test]
    fn audio_from_our_own_monitor_is_tagged_so_the_session_drops_it() {
        let mut m = MockLinux::new(true, true);
        m.events = vec![LinuxEvent::Buffer {
            host_ms: 1.0,
            data: vec![0.1; 96],
            rate: 48_000,
            channels: 2,
            source: "swarm-sink.monitor".into(),
        }];
        let mut b = LinuxBackend::new(m, policy());
        b.start(&params(), 0.0).unwrap();
        let origin = b
            .poll(2.0)
            .into_iter()
            .find_map(|e| {
                if let BackendEvent::Buffer(r) = e {
                    Some(r.origin)
                } else {
                    None
                }
            })
            .unwrap();
        assert!(!policy().allows(&origin));
    }

    #[test]
    fn stop_is_idempotent_and_permission_is_granted_by_default() {
        let mut b = backend(true, true);
        b.start(&params(), 0.0).unwrap();
        b.stop();
        b.stop();
        assert_eq!(b.api().closed, 1, "only the open monitor is closed, once");
        assert_eq!(b.permission(), PermissionState::Granted);
        assert_eq!(b.device_latency_ms(), 12.0);
    }

    #[test]
    fn only_the_removal_of_the_captured_monitor_stops_capture() {
        let mut b = backend(true, false);
        b.start(&params(), 0.0).unwrap(); // captures alsa_output.pci.monitor
        b.api_mut().events = vec![LinuxEvent::SourceRemoved("hdmi.monitor".into())];
        assert!(
            b.poll(0.0)
                .iter()
                .all(|e| !matches!(e, BackendEvent::Removed(_))),
            "an unused monitor disappearing must not stop capture"
        );
        b.api_mut().events = vec![LinuxEvent::SourceRemoved("alsa_output.pci.monitor".into())];
        assert!(b
            .poll(0.0)
            .iter()
            .any(|e| matches!(e, BackendEvent::Removed(id) if id == "alsa_output.pci.monitor")));
    }
}
