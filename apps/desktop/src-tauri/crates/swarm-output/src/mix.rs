//! Per-endpoint mix: the host's gate (mute / solo / level match), the spatial gain, and an
//! optional bass / mid-high split (Smart Zone Split), applied to what is written to one speaker.
//!
//! The split is a Linkwitz-Riley 4th-order crossover (two cascaded Butterworth sections per band),
//! the same maths as `lr4Coefficients` in `@swarm/core`, so the two bands add back flat. Changes
//! are slewed over [`RAMP_MS`] so a mute or a preset change never clicks. With nothing to do the
//! stage is a straight wire and leaves the samples untouched.

/// Where the bass band ends and mids/highs begin (the ticket allows ~120-200 Hz).
pub const SPLIT_HZ: f64 = 160.0;
/// How long a gain or band change takes to settle.
pub const RAMP_MS: f64 = 20.0;

const BUTTERWORTH_Q: f64 = std::f64::consts::FRAC_1_SQRT_2;

/// Normalised biquad coefficients (`y = b0x + b1x1 + b2x2 - a1y1 - a2y2`).
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Coeffs {
    pub b0: f64,
    pub b1: f64,
    pub b2: f64,
    pub a1: f64,
    pub a2: f64,
}

fn section(low: bool, fc: f64, fs: f64) -> Coeffs {
    let w0 = 2.0 * std::f64::consts::PI * fc / fs;
    let cos = w0.cos();
    let alpha = w0.sin() / (2.0 * BUTTERWORTH_Q);
    let a0 = 1.0 + alpha;
    let edge = if low { 1.0 - cos } else { 1.0 + cos };
    Coeffs {
        b0: edge / 2.0 / a0,
        b1: if low { edge } else { -edge } / a0,
        b2: edge / 2.0 / a0,
        a1: -2.0 * cos / a0,
        a2: (1.0 - alpha) / a0,
    }
}

/// The two cascaded sections of each band: `(low, high)`.
pub fn lr4_sections(fc: f64, fs: f64) -> ([Coeffs; 2], [Coeffs; 2]) {
    let lo = section(true, fc, fs);
    let hi = section(false, fc, fs);
    ([lo, lo], [hi, hi])
}

fn clamp01(v: f32) -> f64 {
    (v as f64).clamp(0.0, 1.0)
}

#[derive(Debug, Clone, Copy, Default)]
struct Biquad {
    z1: f64,
    z2: f64,
}

impl Biquad {
    fn run(&mut self, c: &Coeffs, x: f64) -> f64 {
        let y = c.b0 * x + self.z1;
        self.z1 = c.b1 * x - c.a1 * y + self.z2;
        self.z2 = c.b2 * x - c.a2 * y;
        y
    }
}

/// Filter memory for one channel: two low-pass and two high-pass sections.
#[derive(Debug, Clone, Copy, Default)]
struct ChannelFilters {
    low: [Biquad; 2],
    high: [Biquad; 2],
}

#[derive(Debug)]
pub struct MixStage {
    channels: usize,
    step: f64,
    low_c: [Coeffs; 2],
    high_c: [Coeffs; 2],
    filters: Vec<ChannelFilters>,
    /// Whether the crossover is in the signal path.
    engaged: bool,
    gain: f64,
    low: f64,
    high: f64,
    target_gain: f64,
    target_low: f64,
    target_high: f64,
}

impl MixStage {
    pub fn new(rate: u32, channels: usize) -> Self {
        let (low_c, high_c) = lr4_sections(SPLIT_HZ, rate as f64);
        Self {
            channels,
            step: 1.0 / (RAMP_MS * rate as f64 / 1000.0).max(1.0),
            low_c,
            high_c,
            filters: vec![ChannelFilters::default(); channels],
            engaged: false,
            gain: 1.0,
            low: 1.0,
            high: 1.0,
            target_gain: 1.0,
            target_low: 1.0,
            target_high: 1.0,
        }
    }

    /// `gain` is the broadband level (gate x spatial gain); `low` / `high` are absolute band
    /// gains, or `None` for no split.
    pub fn set(&mut self, gain: f32, low: Option<f32>, high: Option<f32>) {
        self.target_gain = clamp01(gain);
        self.target_low = low.map_or(1.0, clamp01);
        self.target_high = high.map_or(1.0, clamp01);
        if (self.target_low < 1.0 || self.target_high < 1.0) && !self.engaged {
            self.filters
                .iter_mut()
                .for_each(|f| *f = ChannelFilters::default());
            self.engaged = true;
        }
    }

    /// True when the stage leaves samples untouched.
    pub fn is_passthrough(&self) -> bool {
        !self.engaged && self.gain == 1.0 && self.target_gain == 1.0
    }

    fn slew(cur: &mut f64, target: f64, step: f64) {
        let d = target - *cur;
        *cur = if d.abs() <= step {
            target
        } else {
            *cur + step * d.signum()
        };
    }

    pub fn process(&mut self, interleaved: &mut [f32]) {
        if self.is_passthrough() {
            return;
        }
        let ch = self.channels;
        for frame in interleaved.chunks_exact_mut(ch) {
            Self::slew(&mut self.gain, self.target_gain, self.step);
            Self::slew(&mut self.low, self.target_low, self.step);
            Self::slew(&mut self.high, self.target_high, self.step);
            // Once both bands are back to full the crossover can leave the path (it sums flat).
            if self.engaged
                && self.target_low >= 1.0
                && self.target_high >= 1.0
                && self.low >= 1.0
                && self.high >= 1.0
            {
                self.engaged = false;
            }
            for (c, sample) in frame.iter_mut().enumerate() {
                let x = *sample as f64;
                let y = if self.engaged {
                    let f = &mut self.filters[c];
                    let lo1 = f.low[0].run(&self.low_c[0], x);
                    let lo = f.low[1].run(&self.low_c[1], lo1);
                    let hi1 = f.high[0].run(&self.high_c[0], x);
                    let hi = f.high[1].run(&self.high_c[1], hi1);
                    self.low * lo + self.high * hi
                } else {
                    x
                };
                *sample = (y * self.gain) as f32;
            }
        }
    }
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
        assert!(
            y[0] > 0.9,
            "starts from where it was, not from silence: {}",
            y[0]
        );
        assert!(y[1199] < 0.01, "silent within ~25 ms: {}", y[1199]);
        assert!(y[4799].abs() < 1e-6);
        let biggest_step = y
            .windows(2)
            .map(|w| (w[1] - w[0]).abs())
            .fold(0.0f32, f32::max);
        assert!(
            biggest_step < 0.005,
            "no step bigger than a ramp slice: {biggest_step}"
        );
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
        assert!(db(settled_rms(&bass, 1) / std::f64::consts::FRAC_1_SQRT_2) < -40.0);
        assert!(db(settled_rms(&treble, 1) / std::f64::consts::FRAC_1_SQRT_2).abs() < 0.5);
    }

    #[test]
    fn dropping_the_treble_band_keeps_bass_and_removes_treble() {
        let mut s = MixStage::new(FS, 1);
        s.set(1.0, Some(1.0), Some(0.0));
        let bass = run(&mut s, &sine(40.0, 48_000, 1));
        let mut s2 = MixStage::new(FS, 1);
        s2.set(1.0, Some(1.0), Some(0.0));
        let treble = run(&mut s2, &sine(2000.0, 48_000, 1));
        assert!(db(settled_rms(&bass, 1) / std::f64::consts::FRAC_1_SQRT_2).abs() < 0.5);
        assert!(db(settled_rms(&treble, 1) / std::f64::consts::FRAC_1_SQRT_2) < -40.0);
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
            assert!(
                db(settled_rms(&y, 1) / std::f64::consts::FRAC_1_SQRT_2).abs() < 0.5,
                "{f} Hz"
            );
        }
        let _ = &mut s;
    }

    #[test]
    fn stereo_channels_do_not_leak_into_each_other() {
        let mut s = MixStage::new(FS, 2);
        s.set(1.0, Some(0.0), Some(1.0));
        let mut x = vec![0.0f32; 9600];
        for n in 0..4800 {
            x[n * 2] = 0.3 * (n as f32 * 0.05).sin(); // left only
        }
        let y = run(&mut s, &x);
        assert!(
            y.iter().skip(1).step_by(2).all(|v| *v == 0.0),
            "right stayed silent"
        );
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
                    for (name, v) in [
                        ("b0", g.b0),
                        ("b1", g.b1),
                        ("b2", g.b2),
                        ("a1", g.a1),
                        ("a2", g.a2),
                    ] {
                        let w = want[name].as_f64().unwrap();
                        assert!(
                            (v - w).abs() < 1e-9,
                            "{band}[{i}].{name}: {v} vs {w} (fc {fc})"
                        );
                    }
                }
            }
        }
    }
}
