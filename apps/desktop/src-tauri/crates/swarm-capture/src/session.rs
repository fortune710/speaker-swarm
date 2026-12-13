//! Orchestrates one capture session: backend events → format → framing →
//! level meter, with device recovery, permission handling, self-exclusion and
//! silence continuity so nodes never see a recovery as a transmission outage.

use crate::backend::{CaptureBackend, SourceInfo};
use crate::device_watch::WatchConfig;
use crate::exclusion::ExclusionPolicy;
use crate::latency::LatencyExceeded;
use crate::level::Level;
use crate::packetizer::Frame;
use crate::permission::Prompt;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SessionState {
    Idle,
    NeedsPermission,
    Capturing,
    Recovering,
    NoDevice,
}

#[derive(Debug, Clone, PartialEq)]
pub enum Output {
    Frame(Frame),
    Level(Level),
    State(SessionState),
    Prompt(Prompt),
    ClearPrompt,
}

pub struct SessionConfig {
    pub device: Option<String>,
    pub exclusion: ExclusionPolicy,
    pub watch: WatchConfig,
    pub permission_settings_name: String,
    pub permission_deep_link: Option<String>,
}

pub struct CaptureSession<B: CaptureBackend> {
    _b: B,
    _cfg: SessionConfig,
}

impl<B: CaptureBackend> CaptureSession<B> {
    pub fn new(_backend: B, _cfg: SessionConfig) -> Self {
        todo!()
    }
    pub fn start(&mut self, _now: f64) -> Vec<Output> {
        todo!()
    }
    pub fn stop(&mut self, _now: f64) -> Vec<Output> {
        todo!()
    }
    /// Switch source without tearing the session down (DEF-220 "source switching without restart").
    pub fn select_source(&mut self, _now: f64, _id: Option<String>) -> Vec<Output> {
        todo!()
    }
    pub fn tick(&mut self, _now: f64) -> Vec<Output> {
        todo!()
    }
    pub fn state(&self) -> SessionState {
        todo!()
    }
    pub fn sources(&self) -> Vec<SourceInfo> {
        todo!()
    }
    pub fn backend(&self) -> &B {
        todo!()
    }
    pub fn backend_mut(&mut self) -> &mut B {
        todo!()
    }
    /// Capture-side latency: device buffering + resampler delay, checked against 30 ms.
    pub fn latency_ms(&self) -> Result<f64, LatencyExceeded> {
        todo!()
    }
    pub fn last_recovery_ms(&self) -> Option<f64> {
        todo!()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::backend::{BackendEvent, FakeBackend, RawBuffer};
    use crate::exclusion::Origin;
    use crate::permission::PermissionState;
    use crate::{CaptureError, CHANNELS, FRAME_SAMPLES};

    const SETTINGS: &str = "System Settings → Privacy & Security → Screen & System Audio Recording";

    fn cfg() -> SessionConfig {
        SessionConfig {
            device: None,
            exclusion: ExclusionPolicy::new(4242),
            watch: WatchConfig::default(),
            permission_settings_name: SETTINGS.into(),
            permission_deep_link: Some("x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture".into()),
        }
    }

    struct Run {
        frames: Vec<Frame>,
        levels: Vec<Level>,
        states: Vec<(f64, SessionState)>,
        prompts: Vec<Prompt>,
        clears: usize,
    }

    fn collect(run: &mut Run, now: f64, out: Vec<Output>) {
        for o in out {
            match o {
                Output::Frame(f) => run.frames.push(f),
                Output::Level(l) => run.levels.push(l),
                Output::State(s) => run.states.push((now, s)),
                Output::Prompt(p) => run.prompts.push(p),
                Output::ClearPrompt => run.clears += 1,
            }
        }
    }

    /// Drive the session in 10 ms steps like the real audio thread would.
    fn drive<B: CaptureBackend>(s: &mut CaptureSession<B>, run: &mut Run, from: f64, to: f64) {
        let mut t = from;
        while t <= to + 1e-9 {
            let out = s.tick(t);
            collect(run, t, out);
            t += 10.0;
        }
    }

    fn started(b: FakeBackend) -> (CaptureSession<FakeBackend>, Run) {
        let mut s = CaptureSession::new(b, cfg());
        let mut run = Run { frames: vec![], levels: vec![], states: vec![], prompts: vec![], clears: 0 };
        let out = s.start(0.0);
        collect(&mut run, 0.0, out);
        (s, run)
    }

    fn assert_continuous(frames: &[Frame]) {
        for w in frames.windows(2) {
            assert_eq!(w[1].seq, w[0].seq.wrapping_add(1), "seq gap at {}", w[1].seq);
            let dt = w[1].capture_host_ms - w[0].capture_host_ms;
            assert!((dt - 20.0).abs() < 0.5, "timeline step {dt} at seq {}", w[1].seq);
        }
    }

    #[test]
    fn happy_path_emits_contiguous_48k_stereo_frames_and_a_live_level() {
        let (mut s, mut run) = started(FakeBackend::new());
        drive(&mut s, &mut run, 0.0, 1000.0);
        assert_eq!(s.state(), SessionState::Capturing);
        assert!(run.frames.len() >= 45, "{}", run.frames.len());
        assert!(run.frames.iter().all(|f| f.samples.len() == FRAME_SAMPLES * CHANNELS && !f.silence));
        assert_continuous(&run.frames);
        let loud = run.levels.iter().filter(|l| l.peak_db > -7.0).count();
        assert!(loud > 20, "level meter should show the 0.5-amplitude tone (-6 dBFS)");
    }

    #[test]
    fn converts_44k1_5_1_input_to_48k_stereo() {
        let mut b = FakeBackend::new();
        b.rate = 44_100;
        b.channels = 6;
        let (mut s, mut run) = started(b);
        drive(&mut s, &mut run, 0.0, 1000.0);
        assert!(run.frames.len() >= 44);
        assert!(run.frames.iter().all(|f| f.samples.len() == FRAME_SAMPLES * CHANNELS));
        assert_continuous(&run.frames);
    }

    #[test]
    fn default_device_switch_recovers_within_two_seconds_and_nodes_see_silence_not_a_gap() {
        let mut b = FakeBackend::new();
        b.restart_delay_ms = 600.0;
        b.script(1000.0, BackendEvent::DefaultChanged("B".into()));
        let (mut s, mut run) = started(b);
        drive(&mut s, &mut run, 0.0, 3000.0);
        assert_eq!(s.state(), SessionState::Capturing);
        let took = s.last_recovery_ms().expect("recovery measured");
        assert!(took <= 2000.0, "recovery took {took} ms");
        assert_eq!(s.backend().start_calls, vec![None, Some("B".into())]);
        // The gap is filled with DTX silence so the stream timeline never breaks.
        assert_continuous(&run.frames);
        let silent = run.frames.iter().filter(|f| f.silence).count();
        assert!(silent >= 20, "expected ~600 ms of silence frames, got {silent}");
        assert!(run.states.iter().any(|(_, st)| *st == SessionState::Recovering));
        // and audio is back afterwards
        assert!(run.frames.iter().rev().take(20).all(|f| !f.silence));
    }

    #[test]
    fn a_burst_of_device_notifications_restarts_capture_once() {
        let mut b = FakeBackend::new();
        for (i, d) in ["B", "C", "B", "D", "E"].iter().enumerate() {
            b.script(1000.0 + i as f64 * 20.0, BackendEvent::DefaultChanged((*d).into()));
        }
        let (mut s, mut run) = started(b);
        drive(&mut s, &mut run, 0.0, 3000.0);
        assert_eq!(s.backend().start_calls, vec![None, Some("E".into())]);
        assert_eq!(s.state(), SessionState::Capturing);
    }

    #[test]
    fn silent_endpoint_keeps_the_timeline_alive_without_looking_like_an_outage() {
        // WASAPI loopback delivers no packets while nothing is playing.
        let mut b = FakeBackend::new();
        b.emit_audio = false;
        let (mut s, mut run) = started(b);
        drive(&mut s, &mut run, 0.0, 2000.0);
        assert_eq!(s.state(), SessionState::Capturing, "silence is not a failure");
        assert_eq!(s.backend().start_calls.len(), 1, "must not restart a healthy silent endpoint");
        assert!(run.frames.len() >= 90, "{}", run.frames.len());
        assert!(run.frames.iter().all(|f| f.silence));
        assert_continuous(&run.frames);
    }

    #[test]
    fn audio_resumes_after_a_silent_stretch_without_a_timeline_break() {
        let mut b = FakeBackend::new();
        b.emit_audio = false;
        let (mut s, mut run) = started(b);
        drive(&mut s, &mut run, 0.0, 1000.0);
        s.backend_mut().emit_audio = true;
        drive(&mut s, &mut run, 1010.0, 2000.0);
        assert!(run.frames.last().is_some_and(|f| !f.silence));
        assert_continuous(&run.frames);
    }

    #[test]
    fn device_removed_with_no_replacement_reports_no_device_then_recovers_on_hot_plug() {
        let mut b = FakeBackend::new();
        b.script(1000.0, BackendEvent::Removed("A".into()));
        b.script(3000.0, BackendEvent::Added("C".into()));
        let (mut s, mut run) = started(b);
        drive(&mut s, &mut run, 0.0, 2500.0);
        assert_eq!(s.state(), SessionState::NoDevice);
        assert!(!s.backend().is_running());
        drive(&mut s, &mut run, 2510.0, 4500.0);
        assert_eq!(s.state(), SessionState::Capturing);
        assert_eq!(s.backend().start_calls.last().unwrap().as_deref(), Some("C"));
        assert_continuous(&run.frames);
    }

    #[test]
    fn format_change_mid_capture_reinitialises_and_keeps_48k_stereo_output() {
        let mut b = FakeBackend::new();
        b.script(1000.0, BackendEvent::FormatChanged { rate: 96_000, channels: 6 });
        let (mut s, mut run) = started(b);
        drive(&mut s, &mut run, 0.0, 1100.0);
        s.backend_mut().rate = 96_000;
        s.backend_mut().channels = 6;
        drive(&mut s, &mut run, 1110.0, 3000.0);
        assert_eq!(s.state(), SessionState::Capturing);
        assert!(run.frames.iter().all(|f| f.samples.len() == FRAME_SAMPLES * CHANNELS));
        assert_continuous(&run.frames);
    }

    #[test]
    fn own_output_is_excluded_so_the_swarm_cannot_feed_itself() {
        let mut b = FakeBackend::new();
        b.origin = Origin::Process(4242); // our own pid
        let (mut s, mut run) = started(b);
        drive(&mut s, &mut run, 0.0, 1000.0);
        assert!(!run.frames.is_empty());
        assert!(run.frames.iter().all(|f| f.silence), "own audio must never reach the stream");
        assert!(run.levels.iter().all(|l| l.peak_db == f32::NEG_INFINITY));
    }

    #[test]
    fn other_processes_are_captured() {
        let mut b = FakeBackend::new();
        b.origin = Origin::Process(7);
        let (mut s, mut run) = started(b);
        drive(&mut s, &mut run, 0.0, 500.0);
        assert!(run.frames.iter().any(|f| !f.silence));
    }

    #[test]
    fn missing_permission_prompts_and_capture_starts_on_grant_without_restart() {
        let mut b = FakeBackend::new();
        b.permission = PermissionState::Denied;
        let (mut s, mut run) = started(b);
        assert_eq!(s.state(), SessionState::NeedsPermission);
        assert_eq!(run.prompts.len(), 1);
        assert!(run.prompts[0].body.contains(SETTINGS));
        assert!(run.prompts[0].deep_link.is_some());
        drive(&mut s, &mut run, 0.0, 500.0);
        assert!(run.frames.is_empty());
        // user flips the switch in System Settings
        s.backend_mut().permission = PermissionState::Granted;
        s.backend_mut().script(600.0, BackendEvent::PermissionChanged(PermissionState::Granted));
        drive(&mut s, &mut run, 510.0, 1500.0);
        assert_eq!(s.state(), SessionState::Capturing);
        assert_eq!(run.clears, 1);
        assert!(run.frames.iter().any(|f| !f.silence));
    }

    #[test]
    fn start_failing_with_permission_denied_is_treated_as_a_prompt_not_a_crash() {
        let mut b = FakeBackend::new();
        b.start_error = Some(CaptureError::PermissionDenied);
        let (s, run) = started(b);
        assert_eq!(s.state(), SessionState::NeedsPermission);
        assert_eq!(run.prompts.len(), 1);
    }

    #[test]
    fn permission_revoked_mid_capture_stops_cleanly_with_a_prompt() {
        let mut b = FakeBackend::new();
        b.script(1000.0, BackendEvent::PermissionChanged(PermissionState::Revoked));
        let (mut s, mut run) = started(b);
        drive(&mut s, &mut run, 0.0, 1500.0);
        assert_eq!(s.state(), SessionState::NeedsPermission);
        assert!(!s.backend().is_running());
        assert_eq!(run.prompts.len(), 1);
    }

    #[test]
    fn source_switch_changes_device_without_tearing_down_the_session() {
        let (mut s, mut run) = started(FakeBackend::new());
        drive(&mut s, &mut run, 0.0, 500.0);
        let out = s.select_source(510.0, Some("B".into()));
        collect(&mut run, 510.0, out);
        drive(&mut s, &mut run, 520.0, 2000.0);
        assert_eq!(s.state(), SessionState::Capturing);
        assert_eq!(s.backend().start_calls, vec![None, Some("B".into())]);
        assert_continuous(&run.frames);
        // pinned now: a default change must not move us
        s.backend_mut().script(2100.0, BackendEvent::DefaultChanged("Z".into()));
        drive(&mut s, &mut run, 2010.0, 3500.0);
        assert_eq!(s.backend().start_calls.len(), 2);
    }

    #[test]
    fn stop_is_clean_and_idempotent() {
        let (mut s, mut run) = started(FakeBackend::new());
        drive(&mut s, &mut run, 0.0, 300.0);
        let n = run.frames.len();
        collect(&mut run, 310.0, s.stop(310.0));
        collect(&mut run, 320.0, s.stop(320.0));
        drive(&mut s, &mut run, 330.0, 1000.0);
        assert_eq!(s.state(), SessionState::Idle);
        assert_eq!(run.frames.len(), n, "no frames after stop");
        assert!(!s.backend().is_running());
    }

    #[test]
    fn capture_latency_is_within_30ms_and_over_budget_is_reported() {
        let (s, _) = started(FakeBackend::new());
        assert!(s.latency_ms().unwrap() <= 30.0);
        let mut b = FakeBackend::new();
        b.latency_ms = 40.0;
        let (s, _) = started(b);
        assert!(s.latency_ms().is_err());
    }

    #[test]
    fn raw_buffers_with_garbage_do_not_panic() {
        let (mut s, mut run) = started(FakeBackend::new());
        s.backend_mut().script(
            50.0,
            BackendEvent::Buffer(RawBuffer { host_ms: 50.0, data: vec![f32::NAN; 7], rate: 0, channels: 0, origin: Origin::System }),
        );
        s.backend_mut().script(
            60.0,
            BackendEvent::Buffer(RawBuffer { host_ms: 60.0, data: vec![], rate: 48_000, channels: 2, origin: Origin::System }),
        );
        drive(&mut s, &mut run, 0.0, 500.0);
        assert_eq!(s.state(), SessionState::Capturing);
    }
}
