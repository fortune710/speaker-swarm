/// Classic NTP offset/RTT from four timestamps (same time base).
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct NtpSample {
    pub t0: f64,
    pub t1: f64,
    pub t2: f64,
    pub t3: f64,
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct NtpResult {
    pub offset_ms: f64,
    pub rtt_ms: f64,
}

/// offset = ((t1 - t0) + (t2 - t3)) / 2 ; rtt = (t3 - t0) - (t2 - t1)
pub fn compute_ntp(s: NtpSample) -> NtpResult {
    NtpResult {
        offset_ms: ((s.t1 - s.t0) + (s.t2 - s.t3)) / 2.0,
        rtt_ms: (s.t3 - s.t0) - (s.t2 - s.t1),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ntp_matches_formula() {
        let r = compute_ntp(NtpSample {
            t0: 100.0,
            t1: 150.0,
            t2: 152.0,
            t3: 110.0,
        });
        assert_eq!(r.offset_ms, ((150.0 - 100.0) + (152.0 - 110.0)) / 2.0);
        assert_eq!(r.rtt_ms, (110.0 - 100.0) - (152.0 - 150.0));
    }

    #[test]
    fn symmetric_path_recovers_true_offset() {
        // server is +50 ms ahead, 10 ms each way, 1 ms processing
        let t0 = 1000.0;
        let t1 = t0 + 10.0 + 50.0;
        let t2 = t1 + 1.0;
        let t3 = t0 + 10.0 + 1.0 + 10.0;
        let r = compute_ntp(NtpSample { t0, t1, t2, t3 });
        assert!((r.offset_ms - 50.0).abs() < 1e-9);
        assert!((r.rtt_ms - 20.0).abs() < 1e-9);
    }
}
