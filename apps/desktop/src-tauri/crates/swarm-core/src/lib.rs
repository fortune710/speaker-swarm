//! Rust port of `@swarm/core` (packages/core). Pure, allocation-conscious math
//! shared by the desktop audio engine. The TypeScript core is the source of
//! truth: every module has unit tests mirroring the TS tests plus parity tests
//! against fixtures generated from TS (`scripts/gen-parity-fixtures.ts`).

// Index loops deliberately mirror the TS source so reviewers can diff the two.
#![allow(clippy::needless_range_loop)]

pub mod clock;
pub mod dsp;
pub mod playback;
pub mod solver;
pub mod spatial;
pub mod surround;
pub mod trajectory;

pub const VERSION: &str = env!("CARGO_PKG_VERSION");

#[derive(Debug, thiserror::Error, PartialEq)]
pub enum CoreError {
    #[error("FFT size must be power of two")]
    FftSize,
    #[error("fftSize too small for template")]
    FftTooSmall,
    #[error("block length must equal hop ({0})")]
    BlockLength(usize),
}

/// Median with the same semantics as the TS core (even length averages the
/// middle pair, empty is 0).
pub(crate) fn median(values: &[f64]) -> f64 {
    if values.is_empty() {
        return 0.0;
    }
    let mut s = values.to_vec();
    s.sort_by(|a, b| a.partial_cmp(b).unwrap_or(std::cmp::Ordering::Equal));
    let m = s.len() / 2;
    if s.len().is_multiple_of(2) {
        (s[m - 1] + s[m]) / 2.0
    } else {
        s[m]
    }
}

pub(crate) fn mad(values: &[f64], med: f64) -> f64 {
    let dev: Vec<f64> = values.iter().map(|v| (v - med).abs()).collect();
    median(&dev)
}

/// Deterministic PRNG identical to the TS test helper `mulberry32`, used for
/// reproducible simulations and parity fixtures.
pub mod testutil {
    pub struct Mulberry32(u32);

    impl Mulberry32 {
        pub fn new(seed: u32) -> Self {
            Self(seed)
        }
        pub fn next_f64(&mut self) -> f64 {
            self.0 = self.0.wrapping_add(0x6d2b_79f5);
            let mut t = self.0;
            t = (t ^ (t >> 15)).wrapping_mul(t | 1);
            t ^= t.wrapping_add((t ^ (t >> 7)).wrapping_mul(t | 61));
            f64::from(t ^ (t >> 14)) / 4_294_967_296.0
        }
    }
}
