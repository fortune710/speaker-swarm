//! RED STUB: the real mix stage lands in the green commit.

pub const SPLIT_HZ: f64 = 160.0;

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Coeffs {
    pub b0: f64,
    pub b1: f64,
    pub b2: f64,
    pub a1: f64,
    pub a2: f64,
}

pub fn lr4_sections(_fc: f64, _fs: f64) -> ([Coeffs; 2], [Coeffs; 2]) {
    let z = Coeffs { b0: 0.0, b1: 0.0, b2: 0.0, a1: 0.0, a2: 0.0 };
    ([z, z], [z, z])
}

#[derive(Debug)]
pub struct MixStage;

impl MixStage {
    pub fn new(_rate: u32, _channels: usize) -> Self {
        Self
    }
    pub fn set(&mut self, _gain: f32, _low: Option<f32>, _high: Option<f32>) {}
    pub fn is_passthrough(&self) -> bool {
        false
    }
    pub fn process(&mut self, _interleaved: &mut [f32]) {}
}

#[cfg(test)]
mod tests {
    use super::*;

    const FS: u32 = 48_000;

    fn sine(freq: f64, frames: usize, channels: usize) -> Vec<f32> {
        let mut v = Vec::with_capacity(frames * channels);
        for n in 0..frames {
            let s = (2.0 * std::f64::consts::PI * freq * n as f64 / FS as f64).sin() as f32;
            for _ in 0..channels {
                v.push(s);
            }
        }
        v
    }

    /// RMS of the last half of the (mono-interleaved) buffer, once filters have settled.
    fn settled_rms(x: &[f32], channels: usize) -> f64 {
        let tail = &x[x.len() / 2..];
        let ch0: Vec<f64> = tail.iter().step_by(channels).map(|v| *v as f64).collect();
        (ch0.iter().map(|v| v * v).sum::<f64>() / ch0.len() as f64).sqrt()
    }

    fn db(ratio: f64) -> f64 {
        20.0 * ratio.max(1e-12).log10()
    }

    fn run(stage: &mut MixStage, x: &[f32]) -> Vec<f32> {
        let mut y = x.to_vec();
        stage.process(&mut y);
        y
    }

    #[test]
    fn an_untouched_stage_passes_audio_through_exactly() {
        let mut s = MixStage::new(FS, 2);
        assert!(s.is_passthrough());
        let x = sine(440.0, 4800, 2);
        assert_eq!(run(&mut s, &x), x);
    }

    #[test]
    fn a_steady_gain_scales_the_sound() {
        let mut s = MixStage::new(FS, 1);
        s.set(0.5, None, None);
        let x = vec![1.0f32; 4800];
        let y = run(&mut s, &x);
        assert!((y[4799] - 0.5).abs() < 1e-6, "{}", y[4799]);
        assert!(!s.is_passthrough());
    }

    #[test]
    fn muting_ramps_down_instead_of_clicking() {
        let mut s = MixStage::new(FS, 1);
        s.set(0.0, None, None);
        let y = run(&mut s, &vec![1.0f32; 4800]);
        assert!(y[0] > 0.9, "starts from where it was, not from silence: {}", y[0]);
        assert!(y[1199] < 0.01, "silent within ~25 ms: {}", y[1199]);
        assert!(y[4799].abs() < 1e-6);
        let biggest_step = y.windows(2).map(|w| (w[1] - w[0]).abs()).fold(0.0f32, f32::max);
        assert!(biggest_step < 0.005, "no step bigger than a ramp slice: {biggest_step}");
    }

    #[test]
    fn unmuting_ramps_back_up() {
        let mut s = MixStage::new(FS, 1);
        s.set(0.0, None, None);
        run(&mut s, &vec![1.0f32; 4800]);
        s.set(1.0, None, None);
        let y = run(&mut s, &vec![1.0f32; 4800]);
        assert!(y[0] < 0.01);
        assert!((y[4799] - 1.0).abs() < 1e-6);
    }

    #[test]
    fn dropping_the_bass_band_removes_a_bass_tone_but_keeps_a_treble_tone() {
        let mut s = MixStage::new(FS, 1);
        s.set(1.0, Some(0.0), Some(1.0));
        let bass = run(&mut s, &sine(40.0, 48_000, 1));
        let mut s2 = MixStage::new(FS, 1);
        s2.set(1.0, Some(0.0), Some(1.0));
        let treble = run(&mut s2, &sine(2000.0, 48_000, 1));
        assert!(db(settled_rms(&bass, 1) / 0.7071) < -40.0);
        assert!(db(settled_rms(&treble, 1) / 0.7071).abs() < 0.5);
    }

    #[test]
    fn dropping_the_treble_band_keeps_bass_and_removes_treble() {
        let mut s = MixStage::new(FS, 1);
        s.set(1.0, Some(1.0), Some(0.0));
        let bass = run(&mut s, &sine(40.0, 48_000, 1));
        let mut s2 = MixStage::new(FS, 1);
        s2.set(1.0, Some(1.0), Some(0.0));
        let treble = run(&mut s2, &sine(2000.0, 48_000, 1));
        assert!(db(settled_rms(&bass, 1) / 0.7071).abs() < 0.5);
        assert!(db(settled_rms(&treble, 1) / 0.7071) < -40.0);
    }

    #[test]
    fn both_bands_at_full_are_a_straight_wire_again() {
        let mut s = MixStage::new(FS, 1);
        s.set(1.0, Some(0.0), Some(1.0));
        run(&mut s, &sine(440.0, 4800, 1));
        s.set(1.0, Some(1.0), Some(1.0));
        let _ = run(&mut s, &vec![0.0f32; 4800]); // let the ramps finish
        assert!(s.is_passthrough());
        let x = sine(440.0, 4800, 1);
        assert_eq!(run(&mut s, &x), x);
    }

    #[test]
    fn the_two_bands_add_back_to_a_flat_signal() {
        let mut s = MixStage::new(FS, 1);
        s.set(1.0, Some(0.999_999), Some(1.0));
        for f in [60.0, 160.0, 500.0, 5000.0] {
            let mut st = MixStage::new(FS, 1);
            st.set(1.0, Some(0.999_999), Some(1.0));
            let y = run(&mut st, &sine(f, 48_000, 1));
            assert!(db(settled_rms(&y, 1) / 0.7071).abs() < 0.5, "{f} Hz");
        }
        let _ = &mut s;
    }

    #[test]
    fn stereo_channels_do_not_leak_into_each_other() {
        let mut s = MixStage::new(FS, 2);
        s.set(1.0, Some(0.0), Some(1.0));
        let mut x = vec![0.0f32; 9600];
        for n in 0..4800 {
            x[n * 2] = (0.3 * (n as f32 * 0.05).sin()) as f32; // left only
        }
        let y = run(&mut s, &x);
        assert!(y.iter().skip(1).step_by(2).all(|v| *v == 0.0), "right stayed silent");
    }

    #[test]
    fn the_crossover_matches_the_typescript_coefficients() {
        let path = format!(
            "{}/../swarm-core/tests/fixtures/crossover.json",
            env!("CARGO_MANIFEST_DIR")
        );
        let text = std::fs::read_to_string(&path).expect("crossover fixture");
        let cases: serde_json::Value = serde_json::from_str(&text).unwrap();
        let cases = cases.as_array().unwrap();
        assert!(!cases.is_empty());
        for case in cases {
            let fc = case["input"]["fc"].as_f64().unwrap();
            let fs = case["input"]["fs"].as_f64().unwrap();
            let (low, high) = lr4_sections(fc, fs);
            for (band, got) in [("low", low), ("high", high)] {
                for (i, g) in got.iter().enumerate() {
                    let want = &case["expected"][band][i];
                    for (name, v) in [("b0", g.b0), ("b1", g.b1), ("b2", g.b2), ("a1", g.a1), ("a2", g.a2)] {
                        let w = want[name].as_f64().unwrap();
                        assert!((v - w).abs() < 1e-9, "{band}[{i}].{name}: {v} vs {w} (fc {fc})");
                    }
                }
            }
        }
    }
}
