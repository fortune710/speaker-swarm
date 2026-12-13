use super::ntp::{compute_ntp, NtpSample};
use crate::{mad, median};
use std::collections::VecDeque;

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct ClockSample {
    pub offset_ms: f64,
    pub rtt_ms: f64,
    pub local_ms: f64,
}

#[derive(Debug, Clone, Copy)]
pub struct EstimatorConfig {
    pub window_size: usize,
    pub mad_scale: f64,
}

impl Default for EstimatorConfig {
    fn default() -> Self {
        Self {
            window_size: 24,
            mad_scale: 3.0,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct ClockQuality {
    pub offset_ms: f64,
    pub drift_ppm: f64,
    pub samples: usize,
    pub median_rtt_ms: f64,
}

/// Sliding-window estimator: min-RTT preference, MAD outlier rejection,
/// median offset, least-squares ppm drift.
#[derive(Debug, Clone)]
pub struct ClockEstimator {
    samples: VecDeque<ClockSample>,
    cfg: EstimatorConfig,
    offset_ms: f64,
    drift_ppm: f64,
}

impl ClockEstimator {
    pub fn new(cfg: EstimatorConfig) -> Self {
        Self {
            samples: VecDeque::new(),
            cfg,
            offset_ms: 0.0,
            drift_ppm: 0.0,
        }
    }

    pub fn push(&mut self, s: NtpSample) -> ClockSample {
        let r = compute_ntp(s);
        let entry = ClockSample {
            offset_ms: r.offset_ms,
            rtt_ms: r.rtt_ms,
            local_ms: s.t3,
        };
        self.samples.push_back(entry);
        while self.samples.len() > self.cfg.window_size {
            self.samples.pop_front();
        }
        self.recompute();
        entry
    }

    fn recompute(&mut self) {
        if self.samples.is_empty() {
            return;
        }
        let rtts: Vec<f64> = self.samples.iter().map(|s| s.rtt_ms).collect();
        let min_rtt = rtts.iter().cloned().fold(f64::INFINITY, f64::min);
        let rtt_med = median(&rtts);
        let rtt_mad = {
            let m = mad(&rtts, rtt_med);
            if m == 0.0 {
                1e-6
            } else {
                m
            }
        };

        // Prefer samples near min RTT; reject MAD outliers on RTT.
        let filtered: Vec<ClockSample> = self
            .samples
            .iter()
            .copied()
            .filter(|s| {
                let near_min = s.rtt_ms <= min_rtt * 1.5 + 1.0;
                let not_outlier = (s.rtt_ms - rtt_med).abs() <= self.cfg.mad_scale * rtt_mad;
                near_min || not_outlier
            })
            .collect();
        let used: Vec<ClockSample> = if filtered.is_empty() {
            self.samples.iter().copied().collect()
        } else {
            filtered
        };

        let offsets: Vec<f64> = used.iter().map(|s| s.offset_ms).collect();
        self.offset_ms = median(&offsets);

        // Least-squares drift (ppm) of offset vs local time.
        if used.len() >= 4 {
            let n = used.len() as f64;
            let x_mean = used.iter().map(|s| s.local_ms).sum::<f64>() / n;
            let y_mean = used.iter().map(|s| s.offset_ms).sum::<f64>() / n;
            let (mut num, mut den) = (0.0, 0.0);
            for s in &used {
                let dx = s.local_ms - x_mean;
                num += dx * (s.offset_ms - y_mean);
                den += dx * dx;
            }
            if den > 0.0 {
                self.drift_ppm = (num / den) * 1e6;
            }
        }
    }

    pub fn offset_ms(&self) -> f64 {
        self.offset_ms
    }
    pub fn drift_ppm(&self) -> f64 {
        self.drift_ppm
    }
    pub fn sample_count(&self) -> usize {
        self.samples.len()
    }
    pub fn quality(&self) -> ClockQuality {
        let rtts: Vec<f64> = self.samples.iter().map(|s| s.rtt_ms).collect();
        ClockQuality {
            offset_ms: self.offset_ms,
            drift_ppm: self.drift_ppm,
            samples: self.samples.len(),
            median_rtt_ms: median(&rtts),
        }
    }
    pub fn reset(&mut self) {
        self.samples.clear();
        self.offset_ms = 0.0;
        self.drift_ppm = 0.0;
    }
}

impl Default for ClockEstimator {
    fn default() -> Self {
        Self::new(EstimatorConfig::default())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Build an NTP sample with a given true offset and symmetric one-way delay.
    fn sample(offset: f64, one_way: f64, local: f64) -> NtpSample {
        // server clock = local + offset
        let t0 = local;
        let t1 = t0 + one_way + offset;
        let t2 = t1;
        let t3 = t0 + 2.0 * one_way;
        NtpSample { t0, t1, t2, t3 }
    }

    #[test]
    fn converges_on_stable_offset() {
        let mut e = ClockEstimator::default();
        for i in 0..20 {
            e.push(sample(5.0, 2.0, i as f64 * 1000.0));
        }
        assert!((e.offset_ms() - 5.0).abs() < 1e-9);
        assert_eq!(e.sample_count(), 20);
    }

    #[test]
    fn rejects_rtt_outliers() {
        let mut e = ClockEstimator::default();
        for i in 0..20 {
            e.push(sample(5.0, 2.0, i as f64 * 1000.0));
        }
        // asymmetric spike: huge RTT, wrong offset
        e.push(NtpSample {
            t0: 21_000.0,
            t1: 21_080.0,
            t2: 21_080.0,
            t3: 21_300.0,
        });
        assert!((e.offset_ms() - 5.0).abs() < 0.5);
    }

    #[test]
    fn window_is_bounded() {
        let mut e = ClockEstimator::new(EstimatorConfig {
            window_size: 8,
            mad_scale: 3.0,
        });
        for i in 0..30 {
            e.push(sample(1.0, 1.0, i as f64 * 100.0));
        }
        assert_eq!(e.sample_count(), 8);
    }

    #[test]
    fn estimates_positive_drift_in_ppm() {
        let mut e = ClockEstimator::default();
        // offset grows 50 ppm: 0.05 ms per 1000 ms
        for i in 0..24 {
            let local = i as f64 * 1000.0;
            e.push(sample(local * 50e-6, 2.0, local));
        }
        assert!(
            (e.drift_ppm() - 50.0).abs() < 1.0,
            "drift {}",
            e.drift_ppm()
        );
    }

    #[test]
    fn quality_reports_median_rtt() {
        let mut e = ClockEstimator::default();
        for i in 0..5 {
            e.push(sample(3.0, 2.0, i as f64 * 1000.0));
        }
        let q = e.quality();
        assert_eq!(q.samples, 5);
        assert!((q.median_rtt_ms - 4.0).abs() < 1e-9);
    }

    #[test]
    fn reset_clears_state() {
        let mut e = ClockEstimator::default();
        e.push(sample(3.0, 2.0, 0.0));
        e.reset();
        assert_eq!(e.sample_count(), 0);
        assert_eq!(e.offset_ms(), 0.0);
    }
}
