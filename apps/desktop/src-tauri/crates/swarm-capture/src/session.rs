//! Orchestrates one capture session: backend events → format → framing →
//! level meter, with device recovery, permission handling, self-exclusion and
//! silence continuity so nodes never see a recovery as a transmission outage.

use crate::backend::{BackendEvent, CaptureBackend, RawBuffer, SourceInfo, StartParams};
use crate::device_watch::{Action, DeviceEvent, DeviceWatch, WatchConfig, WatchState};
use crate::exclusion::ExclusionPolicy;
use crate::format::{downmix_to_stereo, Resampler};
use crate::latency::{self, LatencyExceeded, LatencyInputs};
use crate::level::{Level, LevelMeter};
use crate::packetizer::{Frame, Packetizer};
use crate::permission::{PermAction, PermissionFlow, PermissionState, Prompt};
use crate::{CaptureError, CHANNELS, FRAME_MS, SAMPLE_RATE};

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
    /// Non-fatal capability limitation to show next to the source.
    Warning(String),
    /// Capture cannot run and retrying will not fix it (missing prerequisite, exhausted
    /// retries): the host must see why instead of an endless "reconnecting".
    Failure(String),
}

pub struct SessionConfig {
    pub device: Option<String>,
    pub exclusion: ExclusionPolicy,
    pub watch: WatchConfig,
    pub permission_settings_name: String,
    pub permission_deep_link: Option<String>,
}

/// Real audio older than this is never "late" — wait this long before deciding
/// a quiet backend has nothing to say and filling the timeline with silence.
const FILL_AFTER_QUIET_MS: f64 = 60.0;
/// Keep silence this far behind wall time so late OS buffers can still win.
const FILL_HOLD_MS: f64 = 40.0;
/// Longest gap we will paper over with catch-up silence; beyond it the
/// packetizer re-anchors and flags a discontinuity.
const MAX_CATCH_UP_MS: f64 = 1000.0;

pub struct CaptureSession<B: CaptureBackend> {
    backend: B,
    cfg: SessionConfig,
    watch: DeviceWatch,
    perm: PermissionFlow,
    packetizer: Packetizer,
    meter: LevelMeter,
    resampler: Option<((u32, usize), Resampler)>,
    state: SessionState,
    wanted: bool,
    needs_permission: bool,
    last_data_ms: Option<f64>,
    /// Outputs produced while executing actions outside a tick (e.g. a start error).
    pending_outputs: Vec<Output>,
}

impl<B: CaptureBackend> CaptureSession<B> {
    pub fn new(backend: B, cfg: SessionConfig) -> Self {
        let watch = DeviceWatch::new(cfg.watch.clone());
        let perm = PermissionFlow::new(
            &cfg.permission_settings_name,
            cfg.permission_deep_link.as_deref(),
        );
        Self {
            backend,
            cfg,
            watch,
            perm,
            packetizer: Packetizer::new(),
            meter: LevelMeter::new(20.0),
            resampler: None,
            state: SessionState::Idle,
            wanted: false,
            needs_permission: false,
            last_data_ms: None,
            pending_outputs: Vec::new(),
        }
    }

    pub fn start(&mut self, now: f64) -> Vec<Output> {
        let mut out = Vec::new();
        self.wanted = true;
        let acts = self.perm.request_start(self.backend.permission());
        self.exec_perm(now, acts, &mut out);
        out.append(&mut self.pending_outputs);
        self.sync_state(&mut out);
        out
    }

    /// Ask again after the user changed the OS permission. Backends that cannot observe a
    /// grant (WASAPI) never publish one, so without this the session would wait forever.
    pub fn retry(&mut self, now: f64) -> Vec<Output> {
        if !self.wanted {
            return Vec::new();
        }
        self.start(now)
    }

    pub fn stop(&mut self, _now: f64) -> Vec<Output> {
        let mut out = Vec::new();
        self.wanted = false;
        self.needs_permission = false;
        self.perm.cancel();
        let acts = self.watch.stop();
        self.exec_watch(0.0, acts);
        self.backend.release();
        self.sync_state(&mut out);
        out
    }

    /// Switch source without tearing the session down (DEF-220 "source switching without restart").
    pub fn select_source(&mut self, now: f64, id: Option<String>) -> Vec<Output> {
        self.cfg.device = id;
        if self.wanted && self.needs_permission {
            // Choosing a source is an explicit user action: treat it as "try again".
            return self.start(now);
        }
        let mut out = Vec::new();
        if self.wanted && !self.needs_permission {
            let stop = self.watch.stop();
            self.exec_watch(now, stop);
            self.begin_capture(now);
        }
        self.sync_state(&mut out);
        out
    }

    pub fn tick(&mut self, now: f64) -> Vec<Output> {
        let mut out = Vec::new();
        for ev in self.backend.poll(now) {
            // Stopping the backend cannot retract buffers it already returned in this
            // batch; once permission has stopped capture they must not become audio.
            if self.needs_permission && matches!(ev, BackendEvent::Buffer(_)) {
                continue;
            }
            self.on_backend_event(now, ev, &mut out);
        }
        let acts = self.watch.tick(now);
        self.exec_watch(now, acts);
        self.fill_silence(now, &mut out);
        out.append(&mut self.pending_outputs);
        self.sync_state(&mut out);
        out
    }

    pub fn state(&self) -> SessionState {
        self.state
    }

    pub fn sources(&self) -> Vec<SourceInfo> {
        self.backend.list_sources()
    }

    pub fn backend(&self) -> &B {
        &self.backend
    }

    pub fn backend_mut(&mut self) -> &mut B {
        &mut self.backend
    }

    /// Capture-side latency: device buffering + resampler delay, checked against 30 ms.
    pub fn latency_ms(&self) -> Result<f64, LatencyExceeded> {
        let resampler_ms = self
            .resampler
            .as_ref()
            .map_or(0.0, |(_, r)| r.delay_frames() * 1000.0 / SAMPLE_RATE as f64);
        latency::check(LatencyInputs {
            backend_ms: self.backend.device_latency_ms(),
            resampler_ms,
        })
    }

    pub fn last_recovery_ms(&self) -> Option<f64> {
        self.watch.last_recovery_ms()
    }

    // ───────────── internals ─────────────

    fn begin_capture(&mut self, now: f64) {
        let acts = self.watch.begin(now, self.cfg.device.clone());
        self.exec_watch(now, acts);
    }

    fn exec_perm(&mut self, now: f64, acts: Vec<PermAction>, out: &mut Vec<Output>) {
        for a in acts {
            match a {
                PermAction::StartCapture => {
                    self.needs_permission = false;
                    self.begin_capture(now);
                }
                PermAction::StopCapture => {
                    let w = self.watch.stop();
                    self.exec_watch(now, w);
                }
                PermAction::ShowPrompt(p) => {
                    self.needs_permission = true;
                    out.push(Output::Prompt(p));
                }
                PermAction::ClearPrompt => out.push(Output::ClearPrompt),
            }
        }
    }

    fn exec_watch(&mut self, now: f64, acts: Vec<Action>) {
        for a in acts {
            match a {
                Action::Stop => self.backend.stop(),
                Action::Fail(msg) => {
                    self.backend.stop();
                    self.pending_outputs.push(Output::Failure(msg));
                }
                Action::Start { device } | Action::Restart { device } => {
                    self.backend.stop();
                    let params = StartParams {
                        device,
                        exclude_own: self.cfg.exclusion.enabled,
                        own_pid: self.cfg.exclusion.own_pid,
                    };
                    match self.backend.start(&params, now) {
                        Ok(()) => {}
                        Err(CaptureError::PermissionDenied) => {
                            let w = self.watch.stop();
                            for x in w {
                                if x == Action::Stop {
                                    self.backend.stop();
                                }
                            }
                            let acts = self.perm.on_state(PermissionState::Denied);
                            let mut sink = Vec::new();
                            self.exec_perm(now, acts, &mut sink);
                            self.pending_outputs.extend(sink);
                        }
                        Err(e @ CaptureError::Unsupported(_)) => {
                            // A missing prerequisite never fixes itself: say so once, now.
                            let w = self.watch.stop();
                            self.exec_watch(now, w);
                            self.pending_outputs.push(Output::Failure(e.to_string()));
                        }
                        Err(e) => {
                            let more = self
                                .watch
                                .on_event(now, DeviceEvent::StreamError(e.to_string()));
                            self.exec_watch(now, more);
                        }
                    }
                }
            }
        }
    }

    fn on_backend_event(&mut self, now: f64, ev: BackendEvent, out: &mut Vec<Output>) {
        match ev {
            BackendEvent::Started => {
                let a = self.watch.on_event(now, DeviceEvent::DataFlowing);
                self.exec_watch(now, a);
            }
            BackendEvent::Buffer(raw) => {
                let a = self.watch.on_event(now, DeviceEvent::DataFlowing);
                self.exec_watch(now, a);
                self.on_buffer(now, raw, out);
            }
            BackendEvent::DefaultChanged(d) => {
                self.watch_event(now, DeviceEvent::DefaultChanged(d))
            }
            BackendEvent::Removed(d) => self.watch_event(now, DeviceEvent::Removed(d)),
            BackendEvent::Added(d) => self.watch_event(now, DeviceEvent::Added(d)),
            BackendEvent::FormatChanged { rate, channels } => {
                self.watch_event(now, DeviceEvent::FormatChanged { rate, channels })
            }
            BackendEvent::Error(e) => self.watch_event(now, DeviceEvent::StreamError(e)),
            BackendEvent::Warning(m) => out.push(Output::Warning(m)),
            BackendEvent::PermissionChanged(p) => {
                let acts = self.perm.on_state(p);
                self.exec_perm(now, acts, out);
            }
        }
        out.append(&mut self.pending_outputs);
    }

    fn watch_event(&mut self, now: f64, ev: DeviceEvent) {
        let a = self.watch.on_event(now, ev);
        self.exec_watch(now, a);
    }

    fn on_buffer(&mut self, now: f64, raw: RawBuffer, out: &mut Vec<Output>) {
        if raw.rate == 0
            || raw.channels == 0
            || raw.data.is_empty()
            || !raw.data.len().is_multiple_of(raw.channels)
        {
            return;
        }
        // Excluded or corrupt audio becomes silence of the same length so the
        // timeline (and therefore every node's playout) is unaffected.
        let allowed = self.cfg.exclusion.allows(&raw.origin);
        let data: Vec<f32> = raw
            .data
            .iter()
            .map(|&s| if allowed && s.is_finite() { s } else { 0.0 })
            .collect();
        let Ok(stereo) = downmix_to_stereo(&data, raw.channels) else {
            return;
        };
        let key = (raw.rate, raw.channels);
        if self.resampler.as_ref().map(|(k, _)| *k) != Some(key) {
            self.resampler = Some((key, Resampler::new(raw.rate, SAMPLE_RATE, CHANNELS)));
        }
        let pcm = self.resampler.as_mut().unwrap().1.process(&stereo);
        self.last_data_ms = Some(now);

        // If silence filling ran ahead of this buffer's start, close the gap with
        // whole silent frames so stamps stay exactly 20 ms apart.
        if let Some(next) = self.packetizer.next_capture_ms() {
            let gap = raw.host_ms - next;
            if (FRAME_MS as f64..=MAX_CATCH_UP_MS).contains(&gap) {
                let frame_ms = FRAME_MS as f64;
                let n = if self.packetizer.buffered_samples() == 0 {
                    (gap / frame_ms) as usize
                } else {
                    // push_silence discards the partial frame, so the padding must be
                    // measured from the cursor that survives it (the last emitted frame).
                    let from = self.packetizer.emitted_capture_ms().unwrap_or(next);
                    ((raw.host_ms - from) / frame_ms).round().max(0.0) as usize
                };
                let frames = self.packetizer.push_silence(n);
                self.emit(frames, out);
            }
        }
        let frames = self.packetizer.push(&pcm, raw.host_ms);
        self.emit(frames, out);
    }

    fn emit(&mut self, frames: Vec<Frame>, out: &mut Vec<Output>) {
        for mut f in frames {
            if !f.silence && f.samples.iter().all(|s| *s == 0.0) {
                f.silence = true;
            }
            out.push(Output::Level(
                self.meter.process(&f.samples, FRAME_MS as f32),
            ));
            out.push(Output::Frame(f));
        }
    }

    /// Nothing arrived (silent loopback endpoint, device switching, no device):
    /// keep the stream alive with DTX silence so nodes never see an outage.
    fn fill_silence(&mut self, now: f64, out: &mut Vec<Output>) {
        let active = self.wanted
            && !self.needs_permission
            && matches!(
                self.watch.state(),
                WatchState::Capturing | WatchState::Recovering | WatchState::NoDevice
            );
        if !active {
            return;
        }
        if self
            .last_data_ms
            .is_some_and(|t| now - t < FILL_AFTER_QUIET_MS)
        {
            return;
        }
        self.packetizer.ensure_anchor(now);
        // A long stall (suspended thread, laptop sleep) must not be papered over frame by
        // frame: that would build a huge backlog and starve Stop. Jump to live time instead.
        if let Some(next) = self.packetizer.next_capture_ms() {
            if now - FILL_HOLD_MS - next > MAX_CATCH_UP_MS {
                self.packetizer.resync(now - FILL_HOLD_MS);
            }
        }
        let mut frames = Vec::new();
        while let Some(next) = self.packetizer.next_capture_ms() {
            if next + FRAME_MS as f64 > now - FILL_HOLD_MS {
                break;
            }
            frames.extend(self.packetizer.push_silence(1));
        }
        self.emit(frames, out);
    }

    fn sync_state(&mut self, out: &mut Vec<Output>) {
        out.append(&mut self.pending_outputs);
        let next = if !self.wanted {
            SessionState::Idle
        } else if self.needs_permission {
            SessionState::NeedsPermission
        } else {
            match self.watch.state() {
                WatchState::Capturing => SessionState::Capturing,
                WatchState::Recovering => SessionState::Recovering,
                WatchState::NoDevice => SessionState::NoDevice,
                WatchState::Stopped => SessionState::Idle,
            }
        };
        if next != self.state {
            self.state = next;
            out.push(Output::State(next));
        }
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
            permission_deep_link: Some(
                "x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture"
                    .into(),
            ),
        }
    }

    struct Run {
        frames: Vec<Frame>,
        levels: Vec<Level>,
        states: Vec<(f64, SessionState)>,
        prompts: Vec<Prompt>,
        clears: usize,
        failures: Vec<String>,
    }

    fn collect(run: &mut Run, now: f64, out: Vec<Output>) {
        for o in out {
            match o {
                Output::Frame(f) => run.frames.push(f),
                Output::Level(l) => run.levels.push(l),
                Output::State(s) => run.states.push((now, s)),
                Output::Prompt(p) => run.prompts.push(p),
                Output::ClearPrompt => run.clears += 1,
                Output::Warning(_) => {}
                Output::Failure(m) => run.failures.push(m),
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
        let mut run = Run {
            frames: vec![],
            levels: vec![],
            states: vec![],
            prompts: vec![],
            clears: 0,
            failures: vec![],
        };
        let out = s.start(0.0);
        collect(&mut run, 0.0, out);
        (s, run)
    }

    fn assert_continuous(frames: &[Frame]) {
        for w in frames.windows(2) {
            assert_eq!(
                w[1].seq,
                w[0].seq.wrapping_add(1),
                "seq gap at {}",
                w[1].seq
            );
            let dt = w[1].capture_host_ms - w[0].capture_host_ms;
            assert!(
                (dt - 20.0).abs() < 0.5,
                "timeline step {dt} at seq {}",
                w[1].seq
            );
        }
    }

    #[test]
    fn happy_path_emits_contiguous_48k_stereo_frames_and_a_live_level() {
        let (mut s, mut run) = started(FakeBackend::new());
        drive(&mut s, &mut run, 0.0, 1000.0);
        assert_eq!(s.state(), SessionState::Capturing);
        assert!(run.frames.len() >= 45, "{}", run.frames.len());
        assert!(run
            .frames
            .iter()
            .all(|f| f.samples.len() == FRAME_SAMPLES * CHANNELS && !f.silence));
        assert_continuous(&run.frames);
        let loud = run.levels.iter().filter(|l| l.peak_db > -7.0).count();
        assert!(
            loud > 20,
            "level meter should show the 0.5-amplitude tone (-6 dBFS)"
        );
    }

    #[test]
    fn converts_44k1_5_1_input_to_48k_stereo() {
        let mut b = FakeBackend::new();
        b.rate = 44_100;
        b.channels = 6;
        let (mut s, mut run) = started(b);
        drive(&mut s, &mut run, 0.0, 1000.0);
        assert!(run.frames.len() >= 44);
        assert!(run
            .frames
            .iter()
            .all(|f| f.samples.len() == FRAME_SAMPLES * CHANNELS));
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
        assert!(
            silent >= 20,
            "expected ~600 ms of silence frames, got {silent}"
        );
        assert!(run
            .states
            .iter()
            .any(|(t, st)| *t >= 1000.0 && *st == SessionState::Recovering));
        // and audio is back afterwards
        assert!(run.frames.iter().rev().take(20).all(|f| !f.silence));
    }

    #[test]
    fn a_burst_of_device_notifications_restarts_capture_once() {
        let mut b = FakeBackend::new();
        for (i, d) in ["B", "C", "B", "D", "E"].iter().enumerate() {
            b.script(
                1000.0 + i as f64 * 20.0,
                BackendEvent::DefaultChanged((*d).into()),
            );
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
        assert_eq!(
            s.state(),
            SessionState::Capturing,
            "silence is not a failure"
        );
        assert_eq!(
            s.backend().start_calls.len(),
            1,
            "must not restart a healthy silent endpoint"
        );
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
        assert_eq!(
            s.backend().start_calls.last().unwrap().as_deref(),
            Some("C")
        );
        assert_continuous(&run.frames);
    }

    #[test]
    fn format_change_mid_capture_reinitialises_and_keeps_48k_stereo_output() {
        let mut b = FakeBackend::new();
        b.script(
            1000.0,
            BackendEvent::FormatChanged {
                rate: 96_000,
                channels: 6,
            },
        );
        let (mut s, mut run) = started(b);
        drive(&mut s, &mut run, 0.0, 1100.0);
        s.backend_mut().rate = 96_000;
        s.backend_mut().channels = 6;
        drive(&mut s, &mut run, 1110.0, 3000.0);
        assert_eq!(s.state(), SessionState::Capturing);
        assert!(run
            .frames
            .iter()
            .all(|f| f.samples.len() == FRAME_SAMPLES * CHANNELS));
        assert_continuous(&run.frames);
    }

    #[test]
    fn own_output_is_excluded_so_the_swarm_cannot_feed_itself() {
        let mut b = FakeBackend::new();
        b.origin = Origin::Process(4242); // our own pid
        let (mut s, mut run) = started(b);
        drive(&mut s, &mut run, 0.0, 1000.0);
        assert!(!run.frames.is_empty());
        assert!(
            run.frames.iter().all(|f| f.silence),
            "own audio must never reach the stream"
        );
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
        s.backend_mut().script(
            600.0,
            BackendEvent::PermissionChanged(PermissionState::Granted),
        );
        drive(&mut s, &mut run, 510.0, 1500.0);
        assert_eq!(s.state(), SessionState::Capturing);
        assert_eq!(run.clears, 1);
        assert!(run.frames.iter().any(|f| !f.silence));
    }

    #[test]
    fn an_undetermined_permission_still_reaches_the_os_so_a_granted_user_just_captures() {
        let mut b = FakeBackend::new();
        b.permission = PermissionState::NotDetermined;
        b.grant_on_first_attempt = true;
        let (mut s, mut run) = started(b);
        drive(&mut s, &mut run, 0.0, 500.0);
        assert_eq!(s.state(), SessionState::Capturing);
        assert!(
            run.prompts.is_empty(),
            "no app prompt before the OS has refused"
        );
        assert!(run.frames.iter().any(|f| !f.silence));
    }

    #[test]
    fn after_a_refusal_starting_again_retries_without_an_app_restart() {
        let mut b = FakeBackend::new();
        b.permission = PermissionState::NotDetermined; // OS refuses the first attempt
        let (mut s, mut run) = started(b);
        assert_eq!(s.state(), SessionState::NeedsPermission);
        assert_eq!(run.prompts.len(), 1);
        // user flips the switch in System Settings, then presses Start again
        s.backend_mut().permission = PermissionState::Granted;
        let out = s.start(100.0);
        collect(&mut run, 100.0, out);
        drive(&mut s, &mut run, 110.0, 800.0);
        assert_eq!(s.state(), SessionState::Capturing);
        assert!(run.frames.iter().any(|f| !f.silence));
    }

    #[test]
    fn a_long_capture_thread_pause_resyncs_instead_of_building_an_hour_of_silence() {
        let mut b = FakeBackend::new();
        b.emit_audio = false; // silent endpoint: the session anchors and fills with DTX silence
        let (mut s, mut run) = started(b);
        drive(&mut s, &mut run, 0.0, 500.0);
        let before = run.frames.len();
        // the thread cannot tick for an hour
        let out = s.tick(3_600_000.0);
        collect(&mut run, 3_600_000.0, out);
        // the next ticks continue from live time
        for t in [3_600_050.0, 3_600_100.0, 3_600_150.0] {
            let out = s.tick(t);
            collect(&mut run, t, out);
        }
        let built = run.frames.len() - before;
        assert!(built < 80, "built {built} frames for a 1 h pause");
        let last = run.frames.last().unwrap();
        assert!(
            (3_600_000.0 - last.capture_host_ms).abs() < 200.0,
            "resynced to live time"
        );
        assert!(
            run.frames[before..].iter().any(|f| f.discontinuity),
            "the jump is flagged so nodes resync"
        );
    }

    #[test]
    fn buffers_after_a_permission_stop_in_the_same_poll_batch_are_discarded() {
        for revoke_at in [1000.0, 1010.0] {
            let mut b = FakeBackend::new();
            b.script(
                revoke_at,
                BackendEvent::PermissionChanged(PermissionState::Revoked),
            );
            let (mut s, mut run) = started(b);
            drive(&mut s, &mut run, 0.0, revoke_at - 10.0);
            let before = run.frames.len();
            // one poll returns [Revoked, buffer, buffer]
            let out = s.tick(revoke_at + 10.0);
            collect(&mut run, revoke_at + 10.0, out);
            assert_eq!(s.state(), SessionState::NeedsPermission);
            assert_eq!(
                run.frames.len(),
                before,
                "revoke at {revoke_at}: audio leaked after the stop"
            );
        }
    }

    #[test]
    fn a_gap_that_discards_a_partial_frame_pads_from_the_emitted_cursor() {
        let mut s = CaptureSession::new(FakeBackend::new(), cfg());
        let mut out = Vec::new();
        // 19 ms of audio leaves a partial frame pending; the next buffer starts 39 ms later
        let mk = |ms: f64, n: usize| RawBuffer {
            host_ms: ms,
            data: vec![0.25; n * 2],
            rate: 48_000,
            channels: 2,
            origin: Origin::System,
        };
        s.on_buffer(0.0, mk(0.0, 912), &mut out);
        s.on_buffer(58.0, mk(58.0, 960), &mut out);
        let frames: Vec<&Frame> = out
            .iter()
            .filter_map(|o| {
                if let Output::Frame(f) = o {
                    Some(f)
                } else {
                    None
                }
            })
            .collect();
        let audio = frames
            .iter()
            .find(|f| !f.silence)
            .expect("the resumed audio is emitted");
        assert!(
            (audio.capture_host_ms - 58.0).abs() <= 10.0,
            "resumed audio stamped {} instead of ~58",
            audio.capture_host_ms
        );
    }

    #[test]
    fn backend_warnings_reach_the_ui_without_disturbing_capture() {
        let mut b = FakeBackend::new();
        b.script(
            100.0,
            BackendEvent::Warning("own output cannot be excluded".into()),
        );
        let (mut s, mut run) = started(b);
        let mut warned = Vec::new();
        for t in (0..=500).step_by(10) {
            let out = s.tick(f64::from(t));
            warned.extend(out.iter().filter_map(|o| match o {
                Output::Warning(m) => Some(m.clone()),
                _ => None,
            }));
            collect(&mut run, f64::from(t), out);
        }
        assert_eq!(warned, vec!["own output cannot be excluded".to_string()]);
        assert_eq!(s.state(), SessionState::Capturing);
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
        b.script(
            1000.0,
            BackendEvent::PermissionChanged(PermissionState::Revoked),
        );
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
        s.backend_mut()
            .script(2100.0, BackendEvent::DefaultChanged("Z".into()));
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
            BackendEvent::Buffer(RawBuffer {
                host_ms: 50.0,
                data: vec![f32::NAN; 7],
                rate: 0,
                channels: 0,
                origin: Origin::System,
            }),
        );
        s.backend_mut().script(
            60.0,
            BackendEvent::Buffer(RawBuffer {
                host_ms: 60.0,
                data: vec![],
                rate: 48_000,
                channels: 2,
                origin: Origin::System,
            }),
        );
        drive(&mut s, &mut run, 0.0, 500.0);
        assert_eq!(s.state(), SessionState::Capturing);
    }

    #[test]
    fn an_unsupported_start_is_reported_once_and_not_retried() {
        let mut b = FakeBackend::new();
        b.start_error = Some(CaptureError::Unsupported(
            "XDG_RUNTIME_DIR is not set".into(),
        ));
        let (mut s, mut run) = started(b);
        drive(&mut s, &mut run, 0.0, 5_000.0);
        assert_eq!(run.failures.len(), 1, "{:?}", run.failures);
        assert!(run.failures[0].contains("XDG_RUNTIME_DIR"));
        assert_eq!(s.backend().start_calls.len(), 1, "must not retry");
        assert_ne!(s.state(), SessionState::Recovering);
    }

    #[test]
    fn a_start_that_keeps_failing_stops_retrying_and_says_why() {
        let mut b = FakeBackend::new();
        b.start_error = Some(CaptureError::Backend("could not start parec".into()));
        let (mut s, mut run) = started(b);
        drive(&mut s, &mut run, 0.0, 10_000.0);
        assert_eq!(run.failures.len(), 1, "{:?}", run.failures);
        assert!(run.failures[0].contains("parec"));
        // initial attempt + max_retries restarts, then it gives up
        assert_eq!(s.backend().start_calls.len(), 4);
        assert_ne!(s.state(), SessionState::Recovering);
    }

    #[test]
    fn choosing_a_source_after_a_denial_retries_capture() {
        let mut b = FakeBackend::new();
        b.permission = PermissionState::Denied;
        let (mut s, mut run) = started(b);
        drive(&mut s, &mut run, 0.0, 100.0);
        assert!(!run.prompts.is_empty());
        // the user fixes the OS setting; this backend never announces a grant
        s.backend_mut().permission = PermissionState::Granted;
        let out = s.select_source(200.0, None);
        collect(&mut run, 200.0, out);
        drive(&mut s, &mut run, 210.0, 600.0);
        assert_eq!(s.state(), SessionState::Capturing);
    }

    #[test]
    fn ending_the_session_releases_the_backend_but_recovery_stops_do_not() {
        let (mut s, mut run) = started(FakeBackend::new());
        drive(&mut s, &mut run, 0.0, 200.0);
        s.backend_mut()
            .script(300.0, BackendEvent::Removed("A".into()));
        drive(&mut s, &mut run, 210.0, 2_000.0);
        assert_eq!(
            s.backend().release_calls,
            0,
            "watcher stops are not user stops"
        );
        s.stop(2_100.0);
        assert_eq!(s.backend().release_calls, 1);
    }

    #[test]
    fn retry_is_a_noop_unless_capture_was_requested() {
        let (mut s, _) = started(FakeBackend::new());
        s.stop(0.0);
        assert!(s.retry(1.0).is_empty());
    }
}
