//! Convert whatever the OS hands us to 48 kHz stereo f32.

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SampleFormat {
    F32,
    I16,
    /// Packed 3-byte little-endian.
    I24,
    I32,
}

impl SampleFormat {
    pub fn bytes(self) -> usize {
        match self {
            SampleFormat::F32 | SampleFormat::I32 => 4,
            SampleFormat::I16 => 2,
            SampleFormat::I24 => 3,
        }
    }
}

#[derive(Debug, thiserror::Error, PartialEq)]
pub enum FormatError {
    #[error("byte length {0} is not a multiple of the sample size")]
    Misaligned(usize),
    #[error("unsupported channel count {0}")]
    Channels(usize),
}

/// Little-endian PCM bytes → f32 in [-1, 1].
pub fn decode_to_f32(bytes: &[u8], fmt: SampleFormat) -> Result<Vec<f32>, FormatError> {
    let w = fmt.bytes();
    if !bytes.len().is_multiple_of(w) {
        return Err(FormatError::Misaligned(bytes.len()));
    }
    Ok(bytes
        .chunks_exact(w)
        .map(|c| match fmt {
            SampleFormat::F32 => f32::from_le_bytes([c[0], c[1], c[2], c[3]]),
            SampleFormat::I16 => i16::from_le_bytes([c[0], c[1]]) as f32 / 32_768.0,
            SampleFormat::I24 => {
                let v = ((c[0] as i32) | ((c[1] as i32) << 8) | ((c[2] as i32) << 16)) << 8 >> 8;
                v as f32 / 8_388_608.0
            }
            SampleFormat::I32 => {
                i32::from_le_bytes([c[0], c[1], c[2], c[3]]) as f32 / 2_147_483_648.0
            }
        })
        .collect())
}

const SQRT_HALF: f32 = std::f32::consts::FRAC_1_SQRT_2;

/// Interleaved N-channel → interleaved stereo.
///
/// Mono is duplicated. 5.1 (L R C LFE Ls Rs) and 7.1 (L R C LFE Ls Rs Lb Rb)
/// use an ITU-style fold-down scaled so that all channels at full scale in
/// phase cannot clip (so a single channel is quieter than on a stereo device;
/// the trade is documented in docs/capture-latency.md). LFE is dropped. Other
/// counts fold even channels left and odd right, averaged.
pub fn downmix_to_stereo(input: &[f32], channels: usize) -> Result<Vec<f32>, FormatError> {
    match channels {
        0 => Err(FormatError::Channels(0)),
        1 => Ok(input.iter().flat_map(|&s| [s, s]).collect()),
        2 => Ok(input.to_vec()),
        6 | 8 => {
            let surrounds: &[(usize, usize)] = if channels == 6 {
                &[(4, 5)]
            } else {
                &[(4, 5), (6, 7)]
            };
            let norm = 1.0 / (1.0 + SQRT_HALF * (1 + surrounds.len()) as f32);
            Ok(input
                .chunks_exact(channels)
                .flat_map(|f| {
                    let mut l = f[0] + SQRT_HALF * f[2];
                    let mut r = f[1] + SQRT_HALF * f[2];
                    for &(a, b) in surrounds {
                        l += SQRT_HALF * f[a];
                        r += SQRT_HALF * f[b];
                    }
                    [l * norm, r * norm]
                })
                .collect())
        }
        n => Ok(input
            .chunks_exact(n)
            .flat_map(|f| {
                let (mut l, mut r, mut nl, mut nr) = (0.0f32, 0.0f32, 0u32, 0u32);
                for (i, v) in f.iter().enumerate() {
                    if i % 2 == 0 {
                        l += v;
                        nl += 1;
                    } else {
                        r += v;
                        nr += 1;
                    }
                }
                [l / nl.max(1) as f32, r / nr.max(1) as f32]
            })
            .collect()),
    }
}

/// Streaming linear resampler for interleaved audio; state carries across calls
/// so arbitrary chunk sizes give the same output as one big call.
///
/// Linear interpolation is deliberately simple: it is cheap, adds ~1 sample of
/// delay, and keeps the capture budget. It does not band-limit before
/// decimating (96/192 kHz system mixes are rare and mostly empty above 20 kHz);
/// swap in a polyphase filter here if that ever matters.
pub struct Resampler {
    ratio: f64,
    channels: usize,
    identity: bool,
    history: Vec<f32>,
    pos: f64,
}

impl Resampler {
    pub fn new(in_rate: u32, out_rate: u32, channels: usize) -> Self {
        Self {
            ratio: in_rate as f64 / out_rate as f64,
            channels: channels.max(1),
            identity: in_rate == out_rate,
            history: Vec::new(),
            pos: 0.0,
        }
    }

    pub fn process(&mut self, input: &[f32]) -> Vec<f32> {
        if self.identity {
            return input.to_vec();
        }
        let ch = self.channels;
        self.history
            .extend_from_slice(&input[..input.len() / ch * ch]);
        let frames = self.history.len() / ch;
        let mut out = Vec::with_capacity((frames as f64 / self.ratio) as usize * ch + ch);
        while self.pos + 1.0 < frames as f64 {
            let i = self.pos.floor() as usize;
            let frac = (self.pos - i as f64) as f32;
            for c in 0..ch {
                let a = self.history[i * ch + c];
                let b = self.history[(i + 1) * ch + c];
                out.push(a + (b - a) * frac);
            }
            self.pos += self.ratio;
        }
        let consumed = (self.pos.floor() as usize).min(frames);
        self.history.drain(..consumed * ch);
        self.pos -= consumed as f64;
        out
    }

    /// Algorithmic delay in output frames.
    pub fn delay_frames(&self) -> f64 {
        if self.identity {
            0.0
        } else {
            1.0 / self.ratio
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sine(rate: u32, ch: usize, hz: f32, frames: usize, amp: f32) -> Vec<f32> {
        let mut v = Vec::with_capacity(frames * ch);
        for i in 0..frames {
            let s = amp * (2.0 * std::f32::consts::PI * hz * i as f32 / rate as f32).sin();
            for _ in 0..ch {
                v.push(s);
            }
        }
        v
    }

    fn zero_crossings(x: &[f32], ch: usize) -> usize {
        let mut n = 0;
        let mut prev = x[0];
        for i in 1..x.len() / ch {
            let v = x[i * ch];
            if (prev < 0.0) != (v < 0.0) {
                n += 1;
            }
            prev = v;
        }
        n
    }

    #[test]
    fn decodes_i16_i24_i32_f32() {
        let i16b = [0x00u8, 0x80, 0xff, 0x7f, 0x00, 0x00]; // -32768, 32767, 0
        let v = decode_to_f32(&i16b, SampleFormat::I16).unwrap();
        assert_eq!(v[0], -1.0);
        assert!((v[1] - 32767.0 / 32768.0).abs() < 1e-6);
        assert_eq!(v[2], 0.0);
        let i24b = [0x00u8, 0x00, 0x80, 0xff, 0xff, 0x7f]; // -2^23, 2^23-1
        let v = decode_to_f32(&i24b, SampleFormat::I24).unwrap();
        assert_eq!(v[0], -1.0);
        assert!((v[1] - 8_388_607.0 / 8_388_608.0).abs() < 1e-6);
        let i32b = i32::MIN.to_le_bytes();
        assert_eq!(decode_to_f32(&i32b, SampleFormat::I32).unwrap()[0], -1.0);
        let f = 0.25f32.to_le_bytes();
        assert_eq!(decode_to_f32(&f, SampleFormat::F32).unwrap()[0], 0.25);
    }

    #[test]
    fn rejects_misaligned_bytes() {
        assert_eq!(
            decode_to_f32(&[1, 2, 3], SampleFormat::I16),
            Err(FormatError::Misaligned(3))
        );
        assert_eq!(
            decode_to_f32(&[1, 2, 3, 4], SampleFormat::I24),
            Err(FormatError::Misaligned(4))
        );
    }

    #[test]
    fn mono_is_duplicated_and_stereo_passes_through() {
        assert_eq!(
            downmix_to_stereo(&[0.5, -0.5], 1).unwrap(),
            vec![0.5, 0.5, -0.5, -0.5]
        );
        assert_eq!(
            downmix_to_stereo(&[0.1, 0.2, 0.3, 0.4], 2).unwrap(),
            vec![0.1, 0.2, 0.3, 0.4]
        );
    }

    #[test]
    fn surround_downmix_never_clips_and_keeps_centre_in_both_ears() {
        for ch in [6usize, 8] {
            let full = vec![1.0f32; ch * 4];
            let out = downmix_to_stereo(&full, ch).unwrap();
            assert_eq!(out.len(), 8);
            assert!(
                out.iter().all(|v| v.abs() <= 1.0 + 1e-6),
                "{ch}ch clipped: {out:?}"
            );
        }
        // centre only (index 2): equal in L and R, non-zero
        let mut frame = vec![0.0f32; 6];
        frame[2] = 0.8;
        let out = downmix_to_stereo(&frame, 6).unwrap();
        assert!(out[0] > 0.1);
        assert_eq!(out[0], out[1]);
        // LFE (index 3) is dropped
        let mut lfe = vec![0.0f32; 6];
        lfe[3] = 1.0;
        assert!(downmix_to_stereo(&lfe, 6)
            .unwrap()
            .iter()
            .all(|v| *v == 0.0));
        // left-only stays left
        let mut l = vec![0.0f32; 6];
        l[0] = 1.0;
        let out = downmix_to_stereo(&l, 6).unwrap();
        assert!(out[0] > 0.0 && out[1] == 0.0);
    }

    #[test]
    fn rejects_zero_channels() {
        assert_eq!(downmix_to_stereo(&[0.0], 0), Err(FormatError::Channels(0)));
    }

    #[test]
    fn resamples_44k1_to_48k_with_correct_length_and_pitch() {
        let input = sine(44_100, 2, 1000.0, 44_100, 0.5);
        let mut r = Resampler::new(44_100, 48_000, 2);
        let out = r.process(&input);
        let frames = out.len() / 2;
        assert!((frames as i64 - 48_000).abs() <= 2, "frames={frames}");
        // 1 kHz for one second → ~2000 zero crossings regardless of rate
        let zc = zero_crossings(&out, 2) as i64;
        assert!((zc - 2000).abs() <= 3, "zc={zc}");
        let peak = out.iter().fold(0.0f32, |m, v| m.max(v.abs()));
        assert!((0.48..=0.5).contains(&peak), "peak={peak}");
    }

    #[test]
    fn downsamples_96k_and_192k_to_48k() {
        for rate in [96_000u32, 192_000] {
            let input = sine(rate, 2, 1000.0, rate as usize / 2, 0.5);
            let out = Resampler::new(rate, 48_000, 2).process(&input);
            let frames = out.len() / 2;
            assert!((frames as i64 - 24_000).abs() <= 2, "{rate}: {frames}");
            let zc = zero_crossings(&out, 2) as i64;
            assert!((zc - 1000).abs() <= 3, "{rate}: zc={zc}");
        }
    }

    #[test]
    fn same_rate_is_identity() {
        let input = sine(48_000, 2, 440.0, 960, 0.3);
        let out = Resampler::new(48_000, 48_000, 2).process(&input);
        assert_eq!(out, input);
    }

    #[test]
    fn chunked_processing_matches_one_shot_without_discontinuities() {
        let input = sine(44_100, 2, 500.0, 22_050, 0.5);
        let one = Resampler::new(44_100, 48_000, 2).process(&input);
        let mut r = Resampler::new(44_100, 48_000, 2);
        let mut chunked = Vec::new();
        let mut i = 0;
        let mut sizes = [137usize, 1, 441, 1000, 7].iter().cycle();
        while i < input.len() / 2 {
            let n = (*sizes.next().unwrap()).min(input.len() / 2 - i);
            chunked.extend(r.process(&input[i * 2..(i + n) * 2]));
            i += n;
        }
        assert!((one.len() as i64 - chunked.len() as i64).abs() <= 4);
        let n = one.len().min(chunked.len());
        let max_diff = (0..n)
            .map(|k| (one[k] - chunked[k]).abs())
            .fold(0.0f32, f32::max);
        assert!(max_diff < 1e-4, "max_diff={max_diff}");
        let max_step = chunked
            .windows(2)
            .step_by(2)
            .map(|w| (w[1] - w[0]).abs())
            .fold(0.0f32, f32::max);
        assert!(max_step < 0.1, "max_step={max_step}");
    }

    #[test]
    fn reports_a_small_delay() {
        let r = Resampler::new(44_100, 48_000, 2);
        assert!(r.delay_frames() >= 0.0 && r.delay_frames() < 48.0);
    }
}
