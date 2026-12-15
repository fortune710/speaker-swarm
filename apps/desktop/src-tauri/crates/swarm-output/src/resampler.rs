//! Streaming linear-interpolation resampler for interleaved audio, with a ratio that can
//! change at any time (used for clock-drift correction and for device rate conversion).

/// `ratio` = input frames consumed per output frame. Above 1.0 the stream is squeezed
/// (the buffer drains faster); below 1.0 it is stretched.
///
/// The read position only ever advances by `ratio` per output frame, so changing the ratio
/// changes the slope of the position, never its value: no discontinuity, no click. At
/// exactly 1.0 the position stays on whole frames and the audio passes through bit-exact
/// with no added latency.
#[derive(Debug)]
pub struct Resampler {
    channels: usize,
    ratio: f64,
    /// Input frames not yet fully consumed; `pos` indexes into it (in frames).
    pending: Vec<f32>,
    pos: f64,
}

impl Resampler {
    pub fn new(channels: usize) -> Self {
        Self {
            channels: channels.max(1),
            ratio: 1.0,
            pending: Vec::new(),
            pos: 0.0,
        }
    }

    /// Ignores non-finite or non-positive values.
    pub fn set_ratio(&mut self, ratio: f64) {
        if ratio.is_finite() && ratio > 0.0 {
            self.ratio = ratio;
        }
    }

    pub fn ratio(&self) -> f64 {
        self.ratio
    }

    /// Append the resampled `input` (interleaved) to `out`. State carries across calls, so
    /// the chunking of the input never changes the output.
    pub fn process(&mut self, input: &[f32], out: &mut Vec<f32>) {
        let ch = self.channels;
        self.pending
            .extend_from_slice(&input[..input.len() / ch * ch]);
        let frames = self.pending.len() / ch;
        loop {
            let i = self.pos.floor() as usize;
            let frac = self.pos - i as f64;
            if frac == 0.0 {
                if i >= frames {
                    break;
                }
                out.extend_from_slice(&self.pending[i * ch..(i + 1) * ch]);
            } else {
                if i + 1 >= frames {
                    break;
                }
                let f = frac as f32;
                for c in 0..ch {
                    let a = self.pending[i * ch + c];
                    let b = self.pending[(i + 1) * ch + c];
                    out.push(a + (b - a) * f);
                }
            }
            self.pos += self.ratio;
        }
        // Drop what can no longer be read; keep the frame the position sits on.
        let drop = (self.pos.floor() as usize).min(frames);
        self.pending.drain(..drop * ch);
        self.pos -= drop as f64;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sine_stereo(frames: usize, freq: f64, rate: f64) -> Vec<f32> {
        let mut v = Vec::with_capacity(frames * 2);
        for i in 0..frames {
            let s = (2.0 * std::f64::consts::PI * freq * i as f64 / rate).sin() as f32 * 0.8;
            v.push(s);
            v.push(-s);
        }
        v
    }

    fn run(r: &mut Resampler, input: &[f32], chunk_frames: usize) -> Vec<f32> {
        let mut out = Vec::new();
        for c in input.chunks(chunk_frames * 2) {
            r.process(c, &mut out);
        }
        out
    }

    #[test]
    fn ratio_one_is_a_bit_exact_passthrough_with_no_added_latency() {
        let input = sine_stereo(1000, 440.0, 48_000.0);
        let mut r = Resampler::new(2);
        let out = run(&mut r, &input, 480);
        assert_eq!(out, input);
    }

    #[test]
    fn output_length_follows_the_ratio() {
        for ratio in [0.5, 0.9995, 1.0005, 2.0, 48_000.0 / 44_100.0] {
            let input = sine_stereo(48_000, 440.0, 48_000.0);
            let mut r = Resampler::new(2);
            r.set_ratio(ratio);
            let out = run(&mut r, &input, 480);
            let expect = 48_000.0 / ratio;
            let got = (out.len() / 2) as f64;
            assert!(
                (got - expect).abs() <= 2.0,
                "ratio {ratio}: {got} vs {expect}"
            );
            assert_eq!(out.len() % 2, 0);
        }
    }

    #[test]
    fn chunking_does_not_change_the_output() {
        let input = sine_stereo(5000, 300.0, 48_000.0);
        let mut a = Resampler::new(2);
        a.set_ratio(1.0003);
        let mut b = Resampler::new(2);
        b.set_ratio(1.0003);
        let one = run(&mut a, &input, 5000);
        let many = run(&mut b, &input, 37);
        assert!(one.len() > 9_000);
        assert_eq!(one.len(), many.len());
        for (x, y) in one.iter().zip(&many) {
            assert!((x - y).abs() < 1e-6);
        }
    }

    #[test]
    fn a_sine_stays_continuous_across_chunk_boundaries() {
        // 440 Hz at 48 kHz moves at most ~0.0463 per sample at amplitude 0.8.
        let input = sine_stereo(48_000, 440.0, 48_000.0);
        let mut r = Resampler::new(2);
        r.set_ratio(1.0004);
        let out = run(&mut r, &input, 480);
        assert!(out.len() > 90_000, "too little output: {}", out.len());
        let max_step = out
            .chunks(2)
            .zip(out.chunks(2).skip(1))
            .map(|(a, b)| (b[0] - a[0]).abs())
            .fold(0.0_f32, f32::max);
        assert!(max_step < 0.06, "step {max_step}");
    }

    #[test]
    fn changing_the_ratio_midstream_makes_no_click() {
        let input = sine_stereo(96_000, 440.0, 48_000.0);
        let mut r = Resampler::new(2);
        let mut out = Vec::new();
        for (i, c) in input.chunks(480 * 2).enumerate() {
            // flip between squeezing and stretching every chunk, the harshest case
            r.set_ratio(if i % 2 == 0 { 0.9995 } else { 1.0005 });
            r.process(c, &mut out);
        }
        assert!(out.len() > 190_000, "too little output: {}", out.len());
        // a click would show as a step far larger than the sine's own slope
        let max_step = out
            .chunks(2)
            .zip(out.chunks(2).skip(1))
            .map(|(a, b)| (b[0] - a[0]).abs())
            .fold(0.0_f32, f32::max);
        assert!(max_step < 0.06, "click: step {max_step}");
        // and a one-shot jump from 1.0 to 1.0005 is also seamless
        let mut r = Resampler::new(2);
        let mut out = Vec::new();
        r.process(&input[..2000], &mut out);
        r.set_ratio(1.0005);
        r.process(&input[2000..6000], &mut out);
        let max_step = out
            .chunks(2)
            .zip(out.chunks(2).skip(1))
            .map(|(a, b)| (b[0] - a[0]).abs())
            .fold(0.0_f32, f32::max);
        assert!(max_step < 0.06, "step {max_step}");
    }

    #[test]
    fn channels_do_not_bleed_into_each_other() {
        let input = sine_stereo(2000, 100.0, 48_000.0);
        let mut r = Resampler::new(2);
        r.set_ratio(0.97);
        let out = run(&mut r, &input, 100);
        assert!(out.len() > 3_000);
        for f in out.chunks(2) {
            assert!((f[0] + f[1]).abs() < 1e-5, "{f:?}"); // right is the mirror of left
        }
    }

    #[test]
    fn nonsense_ratios_are_ignored() {
        let mut r = Resampler::new(1);
        r.set_ratio(1.0002);
        for bad in [0.0, -1.0, f64::NAN, f64::INFINITY] {
            r.set_ratio(bad);
            assert_eq!(r.ratio(), 1.0002);
        }
    }

    #[test]
    fn linear_ramp_is_interpolated_exactly() {
        let input: Vec<f32> = (0..100).map(|i| i as f32).collect();
        let mut r = Resampler::new(1);
        r.set_ratio(0.5);
        let mut out = Vec::new();
        r.process(&input, &mut out);
        assert!(out.len() >= 195);
        for (k, v) in out.iter().enumerate() {
            assert!((v - k as f32 * 0.5).abs() < 1e-4, "{k}: {v}");
        }
    }
}
