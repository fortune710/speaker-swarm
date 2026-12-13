use super::peaks::PeakResult;

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct ToaResult {
    /// Time of arrival in seconds from capture start
    pub toa_sec: f64,
    /// Time of arrival in samples (sub-sample)
    pub toa_samples: f64,
    /// TDoA vs scheduled emit time (seconds)
    pub tdoa_sec: f64,
}

/// Convert a peak sample index to ToA/TDoA given capture frame metadata.
pub fn toa_from_peak(
    peak: &PeakResult,
    sample_rate: f64,
    current_frame: f64,
    emit_time_sec: f64,
) -> ToaResult {
    let toa_samples = current_frame + peak.refined_index;
    let toa_sec = toa_samples / sample_rate;
    ToaResult {
        toa_sec,
        toa_samples,
        tdoa_sec: toa_sec - emit_time_sec,
    }
}
