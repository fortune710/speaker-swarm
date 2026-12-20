//! System-audio capture pipeline for the desktop host (DEF-218/219/220/221).
//!
//! Everything above the OS call is platform-neutral and unit-tested on every CI
//! runner: format conversion, 20 ms framing with host timestamps, level meter,
//! self-output exclusion, device-change recovery, permission flow and the
//! latency budget. Per-OS code only implements [`backend::CaptureBackend`].

#![allow(clippy::needless_range_loop)]

pub mod backend;
pub mod device_watch;
pub mod driver;
pub mod exclusion;
pub mod format;
pub mod latency;
pub mod level;
pub mod linux;
pub mod linux_cli;
pub mod mac;
#[cfg(target_os = "macos")]
pub mod mac_coreaudio;
pub mod opus;
pub mod packetizer;
pub mod permission;
pub mod platform;
pub mod session;
pub mod streams;
pub mod win;
pub mod win_format;
#[cfg(windows)]
pub mod win_wasapi;

/// Pipeline format shared with the web nodes.
pub const SAMPLE_RATE: u32 = 48_000;
pub const CHANNELS: usize = 2;
pub const FRAME_MS: u32 = 20;
/// Samples per channel in one frame.
pub const FRAME_SAMPLES: usize = 960;

#[derive(Debug, thiserror::Error, PartialEq, Clone)]
pub enum CaptureError {
    #[error("permission denied")]
    PermissionDenied,
    #[error("no capture device available")]
    NoDevice,
    #[error("unsupported on this OS version: {0}")]
    Unsupported(String),
    #[error("backend error: {0}")]
    Backend(String),
}

/// Monotonic milliseconds since the first call. Capture backends stamp buffers
/// with this; the shell maps it to the room clock at start.
pub fn now_ms() -> f64 {
    use std::sync::OnceLock;
    use std::time::Instant;
    static EPOCH: OnceLock<Instant> = OnceLock::new();
    EPOCH.get_or_init(Instant::now).elapsed().as_secs_f64() * 1000.0
}
