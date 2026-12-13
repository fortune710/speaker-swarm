/// Maps host timeline milliseconds to AudioContext time (seconds) and back.
/// Pure math over injected readings.
#[derive(Debug, Clone, Copy, Default)]
pub struct AudioTimestampReading {
    /// AudioContext.currentTime (seconds)
    pub context_time: f64,
    /// performance.now() aligned with the reading (ms)
    pub performance_time: f64,
    pub output_latency_sec: Option<f64>,
    pub base_latency_sec: Option<f64>,
}

#[derive(Debug, Clone, Copy)]
pub struct AudioClockMapState {
    /// host_ms ≈ local_perf_ms + host_offset_ms
    pub host_offset_ms: f64,
}

pub fn host_ms_to_context_time(
    host_ms: f64,
    r: &AudioTimestampReading,
    s: &AudioClockMapState,
) -> f64 {
    let local_perf_ms = host_ms - s.host_offset_ms;
    let delta_perf_sec = (local_perf_ms - r.performance_time) / 1000.0;
    let latency = r.output_latency_sec.unwrap_or(0.0) + r.base_latency_sec.unwrap_or(0.0);
    r.context_time + delta_perf_sec - latency
}

pub fn context_time_to_host_ms(
    context_time: f64,
    r: &AudioTimestampReading,
    s: &AudioClockMapState,
) -> f64 {
    let delta_sec = context_time - r.context_time;
    let local_perf_ms = r.performance_time + delta_sec * 1000.0;
    local_perf_ms + s.host_offset_ms
}

#[cfg(test)]
mod tests {
    use super::*;

    fn reading() -> AudioTimestampReading {
        AudioTimestampReading {
            context_time: 10.0,
            performance_time: 5000.0,
            output_latency_sec: Some(0.02),
            base_latency_sec: Some(0.01),
        }
    }

    #[test]
    fn host_time_maps_with_latency_subtracted() {
        let s = AudioClockMapState {
            host_offset_ms: 100.0,
        };
        // host 5100 => local perf 5000 => delta 0 => 10 - 0.03
        let t = host_ms_to_context_time(5100.0, &reading(), &s);
        assert!((t - 9.97).abs() < 1e-12);
    }

    #[test]
    fn context_to_host_is_inverse_without_latency() {
        let mut r = reading();
        r.output_latency_sec = None;
        r.base_latency_sec = None;
        let s = AudioClockMapState {
            host_offset_ms: -37.5,
        };
        let host = context_time_to_host_ms(12.5, &r, &s);
        let back = host_ms_to_context_time(host, &r, &s);
        assert!((back - 12.5).abs() < 1e-12);
    }
}
