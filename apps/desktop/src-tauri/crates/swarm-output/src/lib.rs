//! Native output to several endpoints (Bluetooth speakers) at once.
//!
//! Everything above the OS call is platform-neutral and tested on every CI runner:
//! a per-endpoint delay line, the playout schedule, clock-drift correction and the
//! engine that owns one stream per endpoint. A real backend only implements
//! [`engine::OutputApi`].

pub mod chirp;
pub mod delay;
pub mod drift;
pub mod engine;
pub mod format;
pub mod mix;
pub mod os_transport;
pub mod resampler;
pub mod schedule;
pub mod transport;

#[derive(Debug, thiserror::Error, PartialEq, Clone)]
pub enum OutputError {
    #[error("endpoint not found: {0}")]
    NotFound(String),
    #[error("endpoint failed: {0}")]
    Stream(String),
    #[error("invalid setting: {0}")]
    InvalidSetting(String),
    #[error("offset {offset_ms} ms is larger than the playout delay {playout_ms} ms; raise the playout delay to at least {needed_ms} ms")]
    OffsetTooLarge {
        offset_ms: f64,
        playout_ms: f64,
        needed_ms: f64,
    },
}

#[cfg(feature = "cpal-backend")]
pub mod cpal_backend;
