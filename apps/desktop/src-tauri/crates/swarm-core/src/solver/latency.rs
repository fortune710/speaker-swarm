pub const SKEW_CEILING_MS: f64 = 25.0;
pub const DELAY_TRIM_MIN_MS: f64 = -50.0;
pub const DELAY_TRIM_MAX_MS: f64 = 50.0;
pub const DELAY_TRIM_STEP_MS: f64 = 1.0;

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct LatencySample {
    pub emit_host_ms: f64,
    pub detect_host_ms: f64,
    pub confidence: f64,
}

#[derive(Debug, Clone, PartialEq)]
pub struct NodeLatencyState {
    pub node_id: String,
    pub measured_output_latency_ms: f64,
    pub delay_trim_ms: f64,
    pub calibrated_at_host_ms: f64,
    pub session_id: String,
    pub skew_warning: bool,
}

/// JS `Math.round`: halves round toward +infinity.
fn js_round(x: f64) -> f64 {
    (x + 0.5).floor()
}

pub fn clamp_trim(ms: f64) -> f64 {
    let stepped = js_round(ms / DELAY_TRIM_STEP_MS) * DELAY_TRIM_STEP_MS;
    stepped.clamp(DELAY_TRIM_MIN_MS, DELAY_TRIM_MAX_MS)
}

/// Effective scheduler offset = measured + clamped trim.
pub fn effective_output_offset_ms(measured_ms: f64, trim_ms: f64) -> f64 {
    measured_ms + clamp_trim(trim_ms)
}

/// Median of high-confidence self-loopback detections.
pub fn estimate_output_latency_ms(samples: &[LatencySample]) -> f64 {
    let mut good: Vec<f64> = samples
        .iter()
        .filter(|s| s.confidence >= 0.35)
        .map(|s| s.detect_host_ms - s.emit_host_ms)
        .filter(|d| d.is_finite() && *d >= 0.0 && *d < 1000.0)
        .collect();
    if good.is_empty() {
        return 0.0;
    }
    good.sort_by(|a, b| a.partial_cmp(b).unwrap());
    let mid = good.len() / 2;
    if good.len().is_multiple_of(2) {
        (good[mid - 1] + good[mid]) / 2.0
    } else {
        good[mid]
    }
}

/// Flag nodes whose measured latency is > ceiling above the room median.
pub fn apply_skew_warnings(states: &[NodeLatencyState]) -> Vec<NodeLatencyState> {
    if states.is_empty() {
        return Vec::new();
    }
    let median = crate::median(
        &states
            .iter()
            .map(|s| s.measured_output_latency_ms)
            .collect::<Vec<_>>(),
    );
    states
        .iter()
        .map(|s| NodeLatencyState {
            delay_trim_ms: clamp_trim(s.delay_trim_ms),
            skew_warning: (s.measured_output_latency_ms - median).abs() > SKEW_CEILING_MS,
            ..s.clone()
        })
        .collect()
}

/// Remove emitter output latency from a raw ToA so the solver sees flight time.
pub fn compensate_toa_for_latency(raw_toa_host_ms: f64, emitter_latency_ms: f64) -> f64 {
    raw_toa_host_ms - emitter_latency_ms
}
