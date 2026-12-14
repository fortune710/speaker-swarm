//! The one trait each OS implements, plus a scriptable fake used by the
//! session tests and by the per-OS adapter tests.

use crate::exclusion::Origin;
use crate::permission::PermissionState;
use crate::CaptureError;

#[derive(Debug, Clone, PartialEq)]
pub struct SourceInfo {
    pub id: String,
    pub name: String,
    pub is_default: bool,
}

#[derive(Debug, Clone)]
pub struct StartParams {
    /// `None` follows the system default output.
    pub device: Option<String>,
    pub exclude_own: bool,
    pub own_pid: u32,
}

#[derive(Debug, Clone, PartialEq)]
pub struct RawBuffer {
    /// Host clock (ms) at the first sample.
    pub host_ms: f64,
    /// Interleaved f32 in the device's native layout.
    pub data: Vec<f32>,
    pub rate: u32,
    pub channels: usize,
    pub origin: Origin,
}

#[derive(Debug, Clone, PartialEq)]
pub enum BackendEvent {
    /// The stream is running (a silent endpoint may legitimately deliver no buffers).
    Started,
    Buffer(RawBuffer),
    DefaultChanged(String),
    Removed(String),
    Added(String),
    FormatChanged {
        rate: u32,
        channels: usize,
    },
    PermissionChanged(PermissionState),
    Error(String),
    /// Capture works but with a limitation the user should know about
    /// (e.g. own output cannot be excluded on this Windows build).
    Warning(String),
}

pub trait CaptureBackend {
    fn list_sources(&self) -> Vec<SourceInfo>;
    fn permission(&self) -> PermissionState;
    fn start(&mut self, params: &StartParams, now_ms: f64) -> Result<(), CaptureError>;
    fn stop(&mut self);
    /// Drain pending events; called every ~10 ms.
    fn poll(&mut self, now_ms: f64) -> Vec<BackendEvent>;
    /// Device-side buffering in ms (period × periods).
    fn device_latency_ms(&self) -> f64;
    /// The user ended the session. Unlike `stop()` (which the recovery logic also calls while
    /// it still wants capture back), this is the cue to stop watching for device changes.
    fn release(&mut self) {}
}

/// Scriptable in-memory backend.
pub struct FakeBackend {
    pub sources: Vec<SourceInfo>,
    pub permission: PermissionState,
    /// Every `start()` call, in order.
    pub start_calls: Vec<Option<String>>,
    pub stop_calls: usize,
    /// Times the user ended the session (`release`).
    pub release_calls: usize,
    /// Time from `start()` to the stream running (device re-open latency).
    pub restart_delay_ms: f64,
    /// False simulates a silent WASAPI loopback endpoint: running, but no buffers.
    pub emit_audio: bool,
    pub rate: u32,
    pub channels: usize,
    pub amplitude: f32,
    pub origin: Origin,
    pub latency_ms: f64,
    /// When set, `start()` fails with this error.
    pub start_error: Option<CaptureError>,
    /// Simulates macOS: permission is unknowable until the first attempt, which the OS grants.
    pub grant_on_first_attempt: bool,
    scripted: Vec<(f64, BackendEvent)>,
    running_since: Option<f64>,
    started_emitted: bool,
    last_emit_ms: f64,
    phase: f64,
}

impl FakeBackend {
    pub fn new() -> Self {
        Self {
            sources: vec![SourceInfo {
                id: "A".into(),
                name: "Speakers".into(),
                is_default: true,
            }],
            permission: PermissionState::Granted,
            start_calls: Vec::new(),
            stop_calls: 0,
            release_calls: 0,
            restart_delay_ms: 0.0,
            emit_audio: true,
            rate: 48_000,
            channels: 2,
            amplitude: 0.5,
            origin: Origin::System,
            latency_ms: 10.0,
            start_error: None,
            grant_on_first_attempt: false,
            scripted: Vec::new(),
            running_since: None,
            started_emitted: false,
            last_emit_ms: 0.0,
            phase: 0.0,
        }
    }
    /// Deliver `ev` on the first poll at or after `at_ms`.
    pub fn script(&mut self, at_ms: f64, ev: BackendEvent) {
        self.scripted.push((at_ms, ev));
        self.scripted.sort_by(|a, b| a.0.partial_cmp(&b.0).unwrap());
    }
    pub fn is_running(&self) -> bool {
        self.running_since.is_some()
    }
}

impl Default for FakeBackend {
    fn default() -> Self {
        Self::new()
    }
}

impl CaptureBackend for FakeBackend {
    fn list_sources(&self) -> Vec<SourceInfo> {
        self.sources.clone()
    }
    fn permission(&self) -> PermissionState {
        self.permission
    }
    fn start(&mut self, params: &StartParams, now_ms: f64) -> Result<(), CaptureError> {
        self.start_calls.push(params.device.clone());
        if let Some(e) = self.start_error.clone() {
            return Err(e);
        }
        if self.permission == PermissionState::NotDetermined && self.grant_on_first_attempt {
            self.permission = PermissionState::Granted;
        }
        if self.permission != PermissionState::Granted {
            return Err(CaptureError::PermissionDenied);
        }
        self.running_since = Some(now_ms + self.restart_delay_ms);
        self.started_emitted = false;
        self.last_emit_ms = now_ms + self.restart_delay_ms;
        Ok(())
    }
    fn stop(&mut self) {
        if self.running_since.take().is_some() {
            self.stop_calls += 1;
        }
    }
    fn release(&mut self) {
        self.release_calls += 1;
    }
    fn poll(&mut self, now_ms: f64) -> Vec<BackendEvent> {
        let mut out = Vec::new();
        while self.scripted.first().is_some_and(|(t, _)| *t <= now_ms) {
            out.push(self.scripted.remove(0).1);
        }
        let Some(since) = self.running_since else {
            return out;
        };
        if now_ms < since {
            return out;
        }
        if !self.started_emitted {
            self.started_emitted = true;
            out.push(BackendEvent::Started);
        }
        if !self.emit_audio {
            // A silent endpoint delivers nothing, but wall time still passes.
            self.last_emit_ms = (now_ms / 10.0).floor() * 10.0;
        } else {
            // 10 ms chunks of a 200 Hz tone at the device's native rate/layout.
            while self.last_emit_ms + 10.0 <= now_ms + 1e-9 {
                let frames = (self.rate as f64 * 0.01).round() as usize;
                let mut data = Vec::with_capacity(frames * self.channels);
                for _ in 0..frames {
                    let s = self.amplitude * (self.phase * 2.0 * std::f64::consts::PI).sin() as f32;
                    self.phase = (self.phase + 200.0 / self.rate as f64).fract();
                    for _ in 0..self.channels {
                        data.push(s);
                    }
                }
                out.push(BackendEvent::Buffer(RawBuffer {
                    host_ms: self.last_emit_ms,
                    data,
                    rate: self.rate,
                    channels: self.channels,
                    origin: self.origin.clone(),
                }));
                self.last_emit_ms += 10.0;
            }
        }
        out
    }
    fn device_latency_ms(&self) -> f64 {
        self.latency_ms
    }
}
