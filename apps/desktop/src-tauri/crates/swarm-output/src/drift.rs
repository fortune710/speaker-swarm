//! Clock-drift correction.
//!
//! Two speakers' clocks run at slightly different speeds, like two watches. Left alone
//! they drift tens of milliseconds apart over half an hour. We watch how full each
//! endpoint's buffer is and stretch or squeeze the stream by a few parts per million
//! to hold it at a target level.

#[derive(Debug)]
pub struct DriftController {
    target_ms: f64,
    integral: f64,
}

/// The correction never exceeds this, so a glitch cannot produce audible pitch change.
pub const MAX_PPM: f64 = 500.0;
/// Proportional gain: parts per million of correction per millisecond of buffer error.
const KP: f64 = 5.0;
/// Integral gain: ppm per (millisecond x second); removes the steady offset a pure P loop leaves.
const KI: f64 = 0.01;

impl DriftController {
    pub fn new(target_ms: f64) -> Self {
        Self {
            target_ms,
            integral: 0.0,
        }
    }

    /// Given the current buffer level, return the input-frames-per-output-frame ratio
    /// (1.0 = no change; above 1.0 consumes input faster to drain a buffer that is too full).
    pub fn update(&mut self, level_ms: f64, dt_ms: f64) -> f64 {
        let err = level_ms - self.target_ms;
        self.integral += err * dt_ms / 1000.0;
        // Anti-windup: the integral term alone may never ask for more than the cap.
        let limit = MAX_PPM / KI;
        self.integral = self.integral.clamp(-limit, limit);
        let ppm = (KP * err + KI * self.integral).clamp(-MAX_PPM, MAX_PPM);
        1.0 + ppm * 1e-6
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Simulates a device whose clock is `ppm` parts per million off nominal, fed at the
    /// nominal rate, for `minutes`. Returns the worst buffer error (ms) after 2 minutes.
    fn simulate(ppm: f64, minutes: f64) -> (f64, f64) {
        let rate = 48_000.0_f64;
        let target = 100.0;
        let mut level_frames = target * rate / 1000.0;
        let mut ctl = DriftController::new(target);
        let dt_ms = 100.0;
        let ticks = (minutes * 60_000.0 / dt_ms) as usize;
        let mut worst = 0.0_f64;
        let mut last_ratio = 1.0;
        for i in 0..ticks {
            let input = dt_ms * rate / 1000.0; // arrives at the nominal rate
            let out_frames = dt_ms * rate / 1000.0 * (1.0 + ppm * 1e-6); // device pulls at its own rate
            let ratio = ctl.update(level_frames * 1000.0 / rate, dt_ms);
            last_ratio = ratio;
            level_frames += input - out_frames * ratio;
            if i as f64 * dt_ms > 120_000.0 {
                worst = worst.max((level_frames * 1000.0 / rate - target).abs());
            }
        }
        (worst, last_ratio)
    }

    #[test]
    fn a_fast_device_clock_is_held_within_25_ms_over_30_minutes() {
        let (worst, _) = simulate(50.0, 30.0);
        assert!(worst <= 25.0, "worst error {worst} ms");
    }

    #[test]
    fn a_slow_device_clock_is_held_within_25_ms_over_30_minutes() {
        let (worst, _) = simulate(-50.0, 30.0);
        assert!(worst <= 25.0, "worst error {worst} ms");
    }

    #[test]
    fn without_correction_the_same_clocks_would_drift_past_the_limit() {
        // Documents why this module exists: 50 ppm for 30 min is 90 ms.
        let drift_ms = 50.0e-6 * 30.0 * 60_000.0;
        assert!(drift_ms > 25.0);
    }

    #[test]
    fn a_perfect_clock_stays_at_no_correction() {
        let (_, ratio) = simulate(0.0, 5.0);
        assert!((ratio - 1.0).abs() < 1e-6, "ratio {ratio}");
    }

    #[test]
    fn the_correction_is_capped() {
        let mut c = DriftController::new(100.0);
        let r = c.update(10_000.0, 100.0);
        assert!((r - 1.0).abs() <= MAX_PPM * 1e-6 + 1e-12, "ratio {r}");
    }
}
