//! Capture-side latency budget (≤30 ms): the time from sound leaving the OS
//! mixer to PCM being available to the pipeline. Framing/encode (20 ms frame)
//! is accounted separately in the stream budget (docs/capture-latency.md).

pub const CAPTURE_LATENCY_BUDGET_MS: f64 = 30.0;

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct LatencyInputs {
    pub backend_ms: f64,
    pub resampler_ms: f64,
}

#[derive(Debug, thiserror::Error, PartialEq)]
#[error("capture latency {measured_ms:.1} ms exceeds the {limit_ms:.0} ms budget")]
pub struct LatencyExceeded {
    pub measured_ms: f64,
    pub limit_ms: f64,
}

/// Device buffering: `period_frames` per period, `periods` periods in flight.
pub fn backend_latency_ms(period_frames: u32, periods: u32, rate: u32) -> f64 {
    period_frames as f64 * periods as f64 / rate as f64 * 1000.0
}

pub fn capture_latency_ms(i: LatencyInputs) -> f64 {
    i.backend_ms + i.resampler_ms
}

pub fn check(i: LatencyInputs) -> Result<f64, LatencyExceeded> {
    let ms = capture_latency_ms(i);
    if ms <= CAPTURE_LATENCY_BUDGET_MS + 1e-9 {
        Ok(ms)
    } else {
        Err(LatencyExceeded {
            measured_ms: ms,
            limit_ms: CAPTURE_LATENCY_BUDGET_MS,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn period_arithmetic() {
        assert!((backend_latency_ms(480, 1, 48_000) - 10.0).abs() < 1e-9);
        assert!((backend_latency_ms(480, 2, 48_000) - 20.0).abs() < 1e-9);
        assert!((backend_latency_ms(441, 1, 44_100) - 10.0).abs() < 1e-9);
    }

    #[test]
    fn typical_configurations_fit_the_budget() {
        let l = check(LatencyInputs {
            backend_ms: backend_latency_ms(480, 2, 48_000),
            resampler_ms: 1.0,
        })
        .unwrap();
        assert!((l - 21.0).abs() < 1e-9);
        assert!(check(LatencyInputs {
            backend_ms: 29.0,
            resampler_ms: 1.0
        })
        .is_ok()); // exactly 30
    }

    #[test]
    fn over_budget_is_reported_with_numbers() {
        let e = check(LatencyInputs {
            backend_ms: backend_latency_ms(480, 3, 48_000),
            resampler_ms: 1.0,
        })
        .unwrap_err();
        assert!((e.measured_ms - 31.0).abs() < 1e-9);
        assert_eq!(e.limit_ms, 30.0);
        assert!(e.to_string().contains("31.0"));
    }
}
