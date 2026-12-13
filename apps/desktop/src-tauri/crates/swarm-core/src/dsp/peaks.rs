#[derive(Debug, Clone, Copy, PartialEq)]
pub struct PeakResult {
    pub index: usize,
    /// Sub-sample refined index
    pub refined_index: f64,
    pub value: f64,
    pub noise_floor: f64,
}

#[derive(Debug, Clone, Copy, Default)]
pub struct PeakOptions {
    pub k_mad: Option<f64>,
    pub min_index: Option<usize>,
    pub max_index: Option<usize>,
    /// Fraction of global |max| required (default 0.25)
    pub min_rel: Option<f64>,
}

fn median_abs(values: &[f64], stride: usize) -> f64 {
    let mut samples: Vec<f64> = values.iter().step_by(stride).map(|v| v.abs()).collect();
    samples.sort_by(|a, b| a.partial_cmp(b).unwrap_or(std::cmp::Ordering::Equal));
    if samples.is_empty() {
        return 0.0;
    }
    let mid = samples.len() / 2;
    if samples.len().is_multiple_of(2) {
        (samples[mid - 1] + samples[mid]) / 2.0
    } else {
        samples[mid]
    }
}

/// First-strong-peak picker above an adaptive MAD noise floor and a fraction
/// of the global peak (multipath: prefer first arrival, not global max alone).
pub fn pick_first_strong_peak(corr: &[f64], opts: PeakOptions) -> Option<PeakResult> {
    if corr.is_empty() {
        return None;
    }
    let k_mad = opts.k_mad.unwrap_or(6.0);
    let min_rel = opts.min_rel.unwrap_or(0.25);
    let min_index = opts.min_index.unwrap_or(0);
    let max_index = opts.max_index.unwrap_or(corr.len() - 1).min(corr.len() - 1);
    if max_index <= min_index {
        return None;
    }

    let mut global_max = 0.0f64;
    for v in &corr[min_index..=max_index] {
        global_max = global_max.max(v.abs());
    }
    if global_max < 1e-15 {
        return None;
    }

    let noise_floor = (median_abs(corr, 8) * 1.4826).max(1e-12);
    let threshold = (noise_floor * k_mad).max(global_max * min_rel);

    let mut best_in_window = f64::NEG_INFINITY;
    let mut best_idx: Option<usize> = None;
    let mut triggered = false;
    let mut window_end = 0usize;
    let window = 32usize;

    for i in (min_index + 1)..max_index {
        let v = corr[i].abs();
        let is_local = v >= corr[i - 1].abs() && v >= corr[i + 1].abs();
        if !triggered && is_local && v >= threshold {
            triggered = true;
            window_end = max_index.min(i + window);
            best_in_window = v;
            best_idx = Some(i);
            continue;
        }
        if triggered {
            if i <= window_end && v > best_in_window {
                best_in_window = v;
                best_idx = Some(i);
            }
            if i > window_end {
                break;
            }
        }
    }

    if best_idx.is_none() {
        // Fallback: global max (clean single path)
        best_idx = (min_index..=max_index).find(|&i| corr[i].abs() == global_max);
    }
    let idx = best_idx?;
    Some(PeakResult {
        index: idx,
        refined_index: parabolic_refine(corr, idx),
        value: corr[idx],
        noise_floor,
    })
}

/// Parabolic interpolation around peak index (clamped to ±0.5).
pub fn parabolic_refine(corr: &[f64], index: usize) -> f64 {
    if index == 0 || index >= corr.len() - 1 {
        return index as f64;
    }
    let y0 = corr[index - 1].abs();
    let y1 = corr[index].abs();
    let y2 = corr[index + 1].abs();
    let denom = 2.0 * (2.0 * y1 - y0 - y2);
    if denom.abs() < 1e-18 {
        return index as f64;
    }
    let delta = (y0 - y2) / denom;
    index as f64 + delta.clamp(-0.5, 0.5)
}
