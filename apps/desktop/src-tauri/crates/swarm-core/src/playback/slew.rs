#[derive(Debug, Clone, Copy)]
pub struct SlewConfig {
    pub kp: f64,
    pub ki: f64,
    pub min_rate: f64,
    pub max_rate: f64,
    pub deadband_ms: f64,
    pub hard_resync_ms: f64,
    pub smooth: f64,
}

impl Default for SlewConfig {
    fn default() -> Self {
        Self {
            kp: 0.0004,
            ki: 0.00002,
            min_rate: 0.999,
            max_rate: 1.001,
            deadband_ms: 1.0,
            hard_resync_ms: 40.0,
            smooth: 0.3,
        }
    }
}

#[derive(Debug, Clone)]
pub struct SlewController {
    cfg: SlewConfig,
    integral: f64,
    rate: f64,
}

impl Default for SlewController {
    fn default() -> Self {
        Self::new(SlewConfig::default())
    }
}

impl SlewController {
    pub fn new(cfg: SlewConfig) -> Self {
        Self {
            cfg,
            integral: 0.0,
            rate: 1.0,
        }
    }
    /// error_ms: measured position − desired (positive = ahead).
    pub fn update(&mut self, error_ms: f64) -> (f64, bool) {
        let c = self.cfg;
        if error_ms.abs() >= c.hard_resync_ms {
            self.integral = 0.0;
            self.rate = 1.0;
            return (self.rate, true);
        }
        if error_ms.abs() <= c.deadband_ms {
            self.integral *= 0.9;
            self.rate += (1.0 - self.rate) * c.smooth;
            return (self.rate, false);
        }
        // Negative error (behind) → speed up
        let e = -error_ms;
        self.integral += e;
        let raw = (1.0 + c.kp * e + c.ki * self.integral).clamp(c.min_rate, c.max_rate);
        self.rate += (raw - self.rate) * c.smooth;
        self.rate = self.rate.clamp(c.min_rate, c.max_rate);
        (self.rate, false)
    }
    pub fn rate(&self) -> f64 {
        self.rate
    }
    pub fn reset(&mut self) {
        self.integral = 0.0;
        self.rate = 1.0;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn hard_resync_resets_rate_and_integral() {
        let mut s = SlewController::new(SlewConfig::default());
        for _ in 0..10 {
            s.update(-10.0);
        }
        assert_eq!(s.update(60.0), (1.0, true));
        assert_eq!(s.rate(), 1.0);
        assert_eq!(s.update(-41.0), (1.0, true));
    }

    #[test]
    fn deadband_relaxes_toward_unity() {
        let mut s = SlewController::new(SlewConfig::default());
        for _ in 0..20 {
            s.update(-20.0);
        }
        assert!(s.rate() > 1.0);
        for _ in 0..60 {
            s.update(0.5);
        }
        assert!((s.rate() - 1.0).abs() < 1e-4);
    }

    #[test]
    fn behind_speeds_up_ahead_slows_down_and_is_clamped() {
        let mut behind = SlewController::new(SlewConfig::default());
        let mut ahead = SlewController::new(SlewConfig::default());
        for _ in 0..500 {
            let (r, h) = behind.update(-30.0);
            assert!(!h && (0.999..=1.001).contains(&r));
            let (r, _) = ahead.update(30.0);
            assert!((0.999..=1.001).contains(&r));
        }
        assert!(behind.rate() > 1.0);
        assert!(ahead.rate() < 1.0);
    }

    #[test]
    fn first_step_matches_hand_computed_pi() {
        let mut s = SlewController::new(SlewConfig::default());
        let (rate, _) = s.update(-10.0);
        // e=10, integral=10 → raw=1+0.0004*10+0.00002*10=1.0042 → clamp 1.001 → smooth .3
        assert!((rate - (1.0 + (1.001 - 1.0) * 0.3)).abs() < 1e-12);
    }

    #[test]
    fn reset_restores_defaults() {
        let mut s = SlewController::new(SlewConfig::default());
        s.update(-20.0);
        s.reset();
        assert_eq!(s.rate(), 1.0);
    }
}
