use super::peaks::PeakResult;

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct ConfidenceResult {
    pub score: f64,
    pub peak_to_sidelobe: f64,
    pub peak_to_noise: f64,
    pub accepted: bool,
}

#[derive(Debug, Clone, Copy, Default)]
pub struct ConfidenceOptions {
    pub reject_below: Option<f64>,
    pub sidelobe_exclude: Option<usize>,
}

/// Confidence in [0,1] from peak-to-sidelobe and peak-to-noise ratios.
pub fn confidence_from_peak(
    corr: &[f64],
    peak: &PeakResult,
    opts: ConfidenceOptions,
) -> ConfidenceResult {
    let reject_below = opts.reject_below.unwrap_or(0.35);
    let exclude = opts.sidelobe_exclude.unwrap_or(32) as i64;
    let peak_abs = peak.value.abs();

    let mut sidelobe = 0.0f64;
    for (i, v) in corr.iter().enumerate() {
        if (i as i64 - peak.index as i64).abs() <= exclude {
            continue;
        }
        sidelobe = sidelobe.max(v.abs());
    }

    let peak_to_sidelobe = if sidelobe > 0.0 {
        peak_abs / sidelobe
    } else {
        20.0
    };
    let peak_to_noise = peak_abs / peak.noise_floor.max(1e-12);

    let ps = 1.0 - (-(peak_to_sidelobe - 1.0).max(0.0) / 3.0).exp();
    let pn = 1.0 - (-(peak_to_noise / 6.0).max(0.0)).exp();
    let score = (0.55 * ps + 0.45 * pn).clamp(0.0, 1.0);

    ConfidenceResult {
        score,
        peak_to_sidelobe,
        peak_to_noise,
        accepted: score >= reject_below,
    }
}
