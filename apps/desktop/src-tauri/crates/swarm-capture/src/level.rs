//! Live level meter (peak-hold with decay, RMS, clip flag), values in dBFS.

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Level {
    pub rms_db: f32,
    pub peak_db: f32,
    pub clipping: bool,
}

pub struct LevelMeter {
    decay_db_per_s: f32,
    held_db: f32,
}

fn to_db(x: f32) -> f32 {
    if x > 0.0 {
        20.0 * x.log10()
    } else {
        f32::NEG_INFINITY
    }
}

impl LevelMeter {
    /// `decay_db_per_s`: how fast the held peak falls.
    pub fn new(decay_db_per_s: f32) -> Self {
        Self {
            decay_db_per_s,
            held_db: f32::NEG_INFINITY,
        }
    }

    /// `dt_ms` is the audio duration of `samples` (interleaved, any channel count).
    /// Non-finite samples are ignored so one bad buffer cannot poison the meter.
    pub fn process(&mut self, samples: &[f32], dt_ms: f32) -> Level {
        let (mut peak, mut sum, mut n, mut clipping) = (0.0f32, 0.0f64, 0usize, false);
        for &s in samples.iter().filter(|s| s.is_finite()) {
            let a = s.abs();
            peak = peak.max(a);
            sum += (s as f64) * (s as f64);
            n += 1;
            clipping |= a >= 1.0;
        }
        let rms = if n > 0 {
            (sum / n as f64).sqrt() as f32
        } else {
            0.0
        };
        let decayed = self.held_db - self.decay_db_per_s * dt_ms / 1000.0;
        self.held_db = to_db(peak).max(decayed);
        Level {
            rms_db: to_db(rms),
            peak_db: self.held_db,
            clipping,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sine(n: usize, amp: f32) -> Vec<f32> {
        (0..n)
            .map(|i| amp * (2.0 * std::f32::consts::PI * 1000.0 * i as f32 / 48_000.0).sin())
            .collect()
    }

    #[test]
    fn full_scale_sine_is_0db_peak_and_minus3db_rms() {
        let l = LevelMeter::new(20.0).process(&sine(4800, 1.0), 100.0);
        assert!(l.peak_db > -0.1 && l.peak_db <= 0.01, "{l:?}");
        assert!((l.rms_db + 3.01).abs() < 0.1, "{l:?}");
    }

    #[test]
    fn silence_is_negative_infinity_and_not_clipping() {
        let l = LevelMeter::new(20.0).process(&[0.0; 960], 20.0);
        assert_eq!(l.rms_db, f32::NEG_INFINITY);
        assert_eq!(l.peak_db, f32::NEG_INFINITY);
        assert!(!l.clipping);
    }

    #[test]
    fn half_scale_is_minus_6db() {
        let l = LevelMeter::new(20.0).process(&sine(4800, 0.5), 100.0);
        assert!((l.peak_db + 6.02).abs() < 0.1, "{l:?}");
    }

    #[test]
    fn clipping_flagged_at_full_scale() {
        let mut m = LevelMeter::new(20.0);
        assert!(m.process(&[0.2, 1.0, -0.3], 1.0).clipping);
        assert!(m.process(&[0.2, 1.4], 1.0).clipping);
        assert!(!m.process(&[0.2, 0.99], 1.0).clipping);
    }

    #[test]
    fn peak_holds_then_decays_by_rate() {
        let mut m = LevelMeter::new(20.0);
        let loud = m.process(&sine(480, 1.0), 10.0).peak_db;
        let after = m.process(&[0.0; 480], 500.0); // half a second of silence
        assert!(
            (loud - after.peak_db - 10.0).abs() < 0.5,
            "loud={loud} after={after:?}"
        );
        assert_eq!(after.rms_db, f32::NEG_INFINITY); // rms is instantaneous
                                                     // never decays below -inf and recovers instantly on a louder block
        let again = m.process(&sine(480, 1.0), 10.0).peak_db;
        assert!(again > -0.1);
    }

    #[test]
    fn nan_input_does_not_poison_the_meter() {
        let mut m = LevelMeter::new(20.0);
        let l = m.process(&[f32::NAN, 0.5], 1.0);
        assert!(l.peak_db.is_finite() && l.rms_db.is_finite());
        assert!(m.process(&[0.25, 0.25], 1.0).peak_db.is_finite());
    }
}
