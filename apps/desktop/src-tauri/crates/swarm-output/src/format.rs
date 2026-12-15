//! Device-format fallback: choosing a supported stream config and converting the engine's
//! stereo stream to the device's channel count and sample rate. Pure and tested; the cpal
//! backend only feeds it what the device reports.

use crate::resampler::Resampler;

/// Channel counts and rates one supported device config covers.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct ConfigRange {
    pub channels: u16,
    pub min_rate: u32,
    pub max_rate: u32,
}

/// Pick the (rate, channels) to open: the wanted format if offered, otherwise the closest
/// rate first (resampling costs quality; channel mapping does not), then the channel count
/// nearest the wanted one, preferring stereo, then mono.
pub fn choose_config(ranges: &[ConfigRange], want_rate: u32, want_ch: u16) -> Option<(u32, u16)> {
    ranges
        .iter()
        .map(|r| {
            let rate = want_rate.clamp(r.min_rate, r.max_rate.max(r.min_rate));
            let ch_rank = match r.channels {
                c if c == want_ch => 0,
                2 => 1,
                1 => 2,
                c => 3 + c as u32,
            };
            ((rate.abs_diff(want_rate), ch_rank), (rate, r.channels))
        })
        .min_by_key(|(score, _)| *score)
        .map(|(_, pick)| pick)
}

/// The sample types we can write to a device, best first.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SampleKind {
    F32,
    I16,
    U16,
}

/// Pick a sample type and (rate, channels): 32-bit float if the device offers any usable format
/// in it, otherwise 16-bit integers, then unsigned 16-bit.
pub fn choose_format(
    offered: &[(SampleKind, Vec<ConfigRange>)],
    want_rate: u32,
    want_ch: u16,
) -> Option<(SampleKind, u32, u16)> {
    for kind in [SampleKind::F32, SampleKind::I16, SampleKind::U16] {
        let ranges: Vec<ConfigRange> = offered
            .iter()
            .filter(|(k, _)| *k == kind)
            .flat_map(|(_, r)| r.iter().copied())
            .collect();
        if let Some((rate, ch)) = choose_config(&ranges, want_rate, want_ch) {
            return Some((kind, rate, ch));
        }
    }
    None
}

/// Stable ids for devices that may share a friendly name: the first keeps the name, later ones
/// get " #2", " #3" in enumeration order. The same function must be used to list and to open.
pub fn assign_ids(names: &[String]) -> Vec<String> {
    let mut seen: std::collections::HashMap<&str, usize> = std::collections::HashMap::new();
    names
        .iter()
        .map(|n| {
            let c = seen.entry(n.as_str()).or_insert(0);
            *c += 1;
            if *c == 1 {
                n.clone()
            } else {
                format!("{n} #{c}")
            }
        })
        .collect()
}

/// Convert one engine sample (-1..1) for an integer device.
pub fn to_i16(v: f32) -> i16 {
    if v.is_nan() {
        return 0;
    }
    (v.clamp(-1.0, 1.0) * i16::MAX as f32).round() as i16
}

pub fn to_u16(v: f32) -> u16 {
    if v.is_nan() {
        return 32768;
    }
    ((v.clamp(-1.0, 1.0) * i16::MAX as f32).round() as i32 + 32768) as u16
}

/// Map interleaved audio from `in_ch` to `out_ch` channels, appending to `out`.
/// Down to mono averages; up from mono duplicates; stereo to N puts L/R in the first two
/// channels and leaves the rest silent; N to fewer drops the extras.
pub fn convert_channels(input: &[f32], in_ch: usize, out_ch: usize, out: &mut Vec<f32>) {
    if in_ch == 0 || out_ch == 0 {
        return;
    }
    for frame in input.chunks_exact(in_ch) {
        if out_ch == 1 {
            out.push(frame.iter().sum::<f32>() / in_ch as f32);
        } else if in_ch == 1 {
            out.extend(std::iter::repeat_n(frame[0], out_ch));
        } else {
            for c in 0..out_ch {
                out.push(frame.get(c).copied().unwrap_or(0.0));
            }
        }
    }
}

/// Engine format (rate, channels) -> device format. A fixed-ratio conversion; the drift
/// correction is a separate resampler in the engine.
pub struct FormatAdapter {
    in_ch: usize,
    out_ch: usize,
    resampler: Resampler,
    scratch: Vec<f32>,
}

impl FormatAdapter {
    pub fn new(in_rate: u32, in_ch: usize, out_rate: u32, out_ch: usize) -> Self {
        let mut resampler = Resampler::new(out_ch);
        resampler.set_ratio(in_rate as f64 / out_rate.max(1) as f64);
        Self {
            in_ch,
            out_ch,
            resampler,
            scratch: Vec::new(),
        }
    }

    pub fn is_passthrough(&self) -> bool {
        self.in_ch == self.out_ch && self.resampler.ratio() == 1.0
    }

    pub fn process(&mut self, input: &[f32], out: &mut Vec<f32>) {
        if self.is_passthrough() {
            out.extend_from_slice(input);
            return;
        }
        // Channels first (cheaper when going to mono), then the rate, at the device layout.
        self.scratch.clear();
        convert_channels(input, self.in_ch, self.out_ch, &mut self.scratch);
        self.resampler.process(&self.scratch, out);
    }
}

/// Frames waiting in a device-format ring, expressed in engine-rate frames.
pub fn queued_engine_frames(
    device_samples: usize,
    dev_ch: usize,
    dev_rate: u32,
    engine_rate: u32,
) -> usize {
    if dev_ch == 0 || dev_rate == 0 {
        return 0;
    }
    let dev_frames = (device_samples / dev_ch) as u64;
    (dev_frames * engine_rate as u64 / dev_rate as u64) as usize
}

#[cfg(test)]
mod tests {
    use super::*;

    fn r(ch: u16, lo: u32, hi: u32) -> ConfigRange {
        ConfigRange {
            channels: ch,
            min_rate: lo,
            max_rate: hi,
        }
    }

    #[test]
    fn the_wanted_format_wins_when_offered() {
        let ranges = [r(1, 8000, 96000), r(2, 44100, 48000)];
        assert_eq!(choose_config(&ranges, 48_000, 2), Some((48_000, 2)));
    }

    #[test]
    fn a_mono_only_device_keeps_the_rate_and_drops_to_mono() {
        assert_eq!(
            choose_config(&[r(1, 8000, 48000)], 48_000, 2),
            Some((48_000, 1))
        );
    }

    #[test]
    fn a_44k_only_device_gets_44k_and_keeps_stereo() {
        let ranges = [r(2, 44_100, 44_100)];
        assert_eq!(choose_config(&ranges, 48_000, 2), Some((44_100, 2)));
    }

    #[test]
    fn the_exact_rate_beats_the_exact_channel_count() {
        let ranges = [r(2, 44_100, 44_100), r(1, 48_000, 48_000)];
        assert_eq!(choose_config(&ranges, 48_000, 2), Some((48_000, 1)));
    }

    #[test]
    fn a_range_that_excludes_48k_is_clamped_to_its_nearest_rate() {
        assert_eq!(
            choose_config(&[r(2, 8000, 16000)], 48_000, 2),
            Some((16_000, 2))
        );
        assert_eq!(
            choose_config(&[r(2, 96000, 192000)], 48_000, 2),
            Some((96_000, 2))
        );
    }

    #[test]
    fn many_channel_devices_are_the_last_choice_and_none_means_none() {
        let ranges = [r(8, 48000, 48000), r(1, 48000, 48000)];
        assert_eq!(choose_config(&ranges, 48_000, 2), Some((48_000, 1)));
        assert_eq!(
            choose_config(&[r(6, 48000, 48000)], 48_000, 2),
            Some((48_000, 6))
        );
        assert_eq!(choose_config(&[], 48_000, 2), None);
    }

    fn conv(input: &[f32], i: usize, o: usize) -> Vec<f32> {
        let mut out = Vec::new();
        convert_channels(input, i, o, &mut out);
        out
    }

    #[test]
    fn stereo_to_mono_averages() {
        assert_eq!(conv(&[1.0, 0.0, 0.5, 0.5], 2, 1), vec![0.5, 0.5]);
    }

    #[test]
    fn mono_to_stereo_and_n_duplicates() {
        assert_eq!(conv(&[0.25, -0.5], 1, 2), vec![0.25, 0.25, -0.5, -0.5]);
        assert_eq!(conv(&[0.25], 1, 3), vec![0.25, 0.25, 0.25]);
    }

    #[test]
    fn stereo_to_n_channels_keeps_left_right_and_silences_the_rest() {
        assert_eq!(conv(&[0.1, 0.2], 2, 4), vec![0.1, 0.2, 0.0, 0.0]);
        assert_eq!(
            conv(&[0.1, 0.2, 0.3, 0.4], 2, 6),
            vec![0.1, 0.2, 0., 0., 0., 0., 0.3, 0.4, 0., 0., 0., 0.]
        );
    }

    #[test]
    fn same_channels_copy_and_n_to_fewer_drops_extras() {
        assert_eq!(conv(&[1.0, 2.0], 2, 2), vec![1.0, 2.0]);
        assert_eq!(conv(&[1.0, 2.0, 3.0, 4.0], 4, 2), vec![1.0, 2.0]);
    }

    #[test]
    fn a_partial_trailing_frame_is_ignored() {
        assert_eq!(conv(&[1.0, 2.0, 3.0], 2, 2), vec![1.0, 2.0]);
    }

    #[test]
    fn same_format_adapter_is_a_passthrough() {
        let mut a = FormatAdapter::new(48_000, 2, 48_000, 2);
        assert!(a.is_passthrough());
        let mut out = Vec::new();
        a.process(&[0.1, 0.2, 0.3, 0.4], &mut out);
        assert_eq!(out, vec![0.1, 0.2, 0.3, 0.4]);
    }

    #[test]
    fn the_adapter_converts_rate_and_channels_together() {
        let mut a = FormatAdapter::new(48_000, 2, 24_000, 1);
        assert!(!a.is_passthrough());
        // 480 stereo frames of a constant -> ~240 mono frames of the same constant
        let input = vec![0.5f32; 480 * 2];
        let mut out = Vec::new();
        a.process(&input, &mut out);
        assert!((out.len() as i64 - 240).abs() <= 1, "{}", out.len());
        assert!(out.iter().all(|v| (v - 0.5).abs() < 1e-6));
    }

    #[test]
    fn the_adapter_44k_to_48k_length_and_chunking() {
        let mut a = FormatAdapter::new(44_100, 2, 48_000, 2);
        let mut out = Vec::new();
        for _ in 0..100 {
            a.process(&vec![0.1f32; 441 * 2], &mut out); // 100 x 10 ms
        }
        assert!(
            (out.len() as i64 / 2 - 48_000).abs() <= 2,
            "{}",
            out.len() / 2
        );
    }

    #[test]
    fn queue_depth_is_reported_in_engine_frames() {
        // 4800 stereo device samples at 48k = 2400 frames
        assert_eq!(queued_engine_frames(4800, 2, 48_000, 48_000), 2400);
        // 2205 mono frames at 44.1k is 50 ms = 2400 engine frames at 48k
        assert_eq!(queued_engine_frames(2205, 1, 44_100, 48_000), 2400);
        assert_eq!(queued_engine_frames(10, 0, 44_100, 48_000), 0);
    }

    #[test]
    fn float_is_preferred_but_integer_only_devices_still_open() {
        let both = [
            (SampleKind::I16, vec![r(2, 48_000, 48_000)]),
            (SampleKind::F32, vec![r(2, 44_100, 44_100)]),
        ];
        assert_eq!(
            choose_format(&both, 48_000, 2),
            Some((SampleKind::F32, 44_100, 2))
        );
        let ints = [(SampleKind::I16, vec![r(2, 48_000, 48_000)])];
        assert_eq!(
            choose_format(&ints, 48_000, 2),
            Some((SampleKind::I16, 48_000, 2))
        );
        let unsigned = [(SampleKind::U16, vec![r(1, 48_000, 48_000)])];
        assert_eq!(
            choose_format(&unsigned, 48_000, 2),
            Some((SampleKind::U16, 48_000, 1))
        );
        assert_eq!(choose_format(&[], 48_000, 2), None);
        assert_eq!(choose_format(&[(SampleKind::F32, vec![])], 48_000, 2), None);
    }

    #[test]
    fn devices_with_the_same_name_get_different_ids() {
        let names: Vec<String> = ["JBL", "Speakers", "JBL", "JBL"]
            .iter()
            .map(|s| s.to_string())
            .collect();
        assert_eq!(
            assign_ids(&names),
            vec!["JBL", "Speakers", "JBL #2", "JBL #3"]
        );
        let ids = assign_ids(&names);
        let mut unique = ids.clone();
        unique.sort();
        unique.dedup();
        assert_eq!(unique.len(), ids.len());
    }

    #[test]
    fn integer_conversion_clips_and_centres() {
        assert_eq!(to_i16(0.0), 0);
        assert_eq!(to_i16(1.0), i16::MAX);
        assert_eq!(to_i16(-1.0), -i16::MAX);
        assert_eq!(to_i16(2.0), i16::MAX);
        assert_eq!(to_i16(f32::NAN), 0);
        assert_eq!(to_u16(0.0), 32768);
        assert_eq!(to_u16(1.0), u16::MAX);
        assert_eq!(to_u16(-1.0), 1);
        assert_eq!(to_u16(-5.0), 1);
    }
}
