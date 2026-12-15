//! Plays the calibration chirp through one speaker at an exact moment.
//!
//! Why: a Bluetooth speaker has no microphone, so to measure how late it sounds the host plays
//! a short chirp through it at a known time and a microphone elsewhere records when it arrives.
//! The chirp is mixed in *after* the speaker's delay compensation, so what is measured is the
//! speaker's raw delay, not the delay we already correct for.

use std::collections::VecDeque;

/// A chirp this far in the past is dropped rather than played late: playing it late would make
/// the speaker look slower than it is. One 20 ms capture frame of slack.
pub const MAX_LATE_MS: f64 = 20.0;

struct Pending {
    /// Engine-clock time (ms) at which the first chirp sample must sound.
    start_ms: f64,
    samples: Vec<f32>,
    /// Next sample to play; `None` until the chirp has started.
    pos: Option<usize>,
}

pub struct ChirpMixer {
    rate: u32,
    channels: usize,
    pending: VecDeque<Pending>,
    dropped_late: usize,
}

impl ChirpMixer {
    pub fn new(rate: u32, channels: usize) -> Self {
        Self {
            rate,
            channels,
            pending: VecDeque::new(),
            dropped_late: 0,
        }
    }

    /// Queue a mono chirp to start at `start_ms` on the engine clock.
    pub fn schedule(&mut self, start_ms: f64, mono: Vec<f32>) {
        let p = Pending {
            start_ms,
            samples: mono,
            pos: None,
        };
        // Keep the queue ordered by start time.
        let at = self
            .pending
            .iter()
            .position(|q| q.start_ms > start_ms)
            .unwrap_or(self.pending.len());
        self.pending.insert(at, p);
    }

    /// Add whatever is due into `frame` (interleaved), which begins at `frame_start_ms`.
    /// Sample-accurate: the chirp starts at the frame position nearest its start time.
    pub fn mix(&mut self, frame_start_ms: f64, frame: &mut [f32]) {
        let frames = frame.len() / self.channels;
        let per_sec = self.rate as f64;
        let mut keep = VecDeque::with_capacity(self.pending.len());
        while let Some(mut p) = self.pending.pop_front() {
            let mut idx = 0usize;
            if p.pos.is_none() {
                let rel = ((p.start_ms - frame_start_ms) * per_sec / 1000.0).round();
                if rel >= frames as f64 {
                    keep.push_back(p); // not due yet
                    continue;
                }
                if rel < 0.0 {
                    if -rel * 1000.0 / per_sec > MAX_LATE_MS {
                        self.dropped_late += 1;
                        continue;
                    }
                } else {
                    idx = rel as usize;
                }
                p.pos = Some(0);
            }
            let mut pos = p.pos.unwrap_or(0);
            while idx < frames && pos < p.samples.len() {
                for c in 0..self.channels {
                    let slot = &mut frame[idx * self.channels + c];
                    *slot = (*slot + p.samples[pos]).clamp(-1.0, 1.0);
                }
                idx += 1;
                pos += 1;
            }
            if pos < p.samples.len() {
                p.pos = Some(pos);
                keep.push_back(p);
            }
        }
        self.pending = keep;
    }

    pub fn is_idle(&self) -> bool {
        self.pending.is_empty()
    }

    /// Chirps dropped because their start time had already passed.
    pub fn dropped_late(&self) -> usize {
        self.dropped_late
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    // 1000 Hz mono: one sample is one millisecond.
    fn mixer() -> ChirpMixer {
        ChirpMixer::new(1000, 1)
    }

    /// Run `frames` consecutive 5-sample frames starting at t=0; return the whole output.
    fn run(m: &mut ChirpMixer, frames: usize) -> Vec<f32> {
        let mut out = Vec::new();
        for i in 0..frames {
            let mut f = vec![0.0; 5];
            m.mix(i as f64 * 5.0, &mut f);
            out.extend(f);
        }
        out
    }

    #[test]
    fn the_chirp_sounds_at_its_start_time_to_the_sample() {
        let mut m = mixer();
        m.schedule(12.0, vec![0.5, 0.25]);
        let out = run(&mut m, 6);
        let first = out.iter().position(|v| *v != 0.0).unwrap();
        assert_eq!(first, 12);
        assert_eq!(&out[12..14], &[0.5, 0.25]);
    }

    #[test]
    fn a_chirp_longer_than_a_frame_continues_without_a_gap() {
        let mut m = mixer();
        m.schedule(3.0, (1..=12).map(|v| v as f32 / 100.0).collect());
        let out = run(&mut m, 6);
        let got: Vec<f32> = out[3..15].to_vec();
        let want: Vec<f32> = (1..=12).map(|v| v as f32 / 100.0).collect();
        assert_eq!(got, want);
        assert!(out[15..].iter().all(|v| *v == 0.0));
        assert!(m.is_idle());
    }

    #[test]
    fn a_chirp_whose_time_has_passed_is_dropped_not_played_late() {
        let mut m = mixer();
        m.schedule(-100.0, vec![1.0; 10]);
        let out = run(&mut m, 3);
        assert!(out.iter().all(|v| *v == 0.0));
        assert_eq!(m.dropped_late(), 1);
        assert!(m.is_idle());
    }

    #[test]
    fn a_chirp_a_few_ms_late_still_plays_from_its_first_sample() {
        // within one frame of slack: starts at the first sample of the frame it was found in
        let mut m = mixer();
        let mut f = vec![0.0; 5];
        m.schedule(100.0, vec![0.5, 0.5]);
        m.mix(105.0, &mut f); // 5 ms late
        assert_eq!(&f[..2], &[0.5, 0.5]);
        assert_eq!(m.dropped_late(), 0);
    }

    #[test]
    fn the_chirp_is_added_to_the_music_not_a_replacement_for_it() {
        let mut m = mixer();
        m.schedule(0.0, vec![0.25]);
        let mut f = vec![0.5; 5];
        m.mix(0.0, &mut f);
        assert_eq!(f[0], 0.75);
        assert_eq!(f[1], 0.5);
    }

    #[test]
    fn the_sum_is_kept_within_full_scale() {
        let mut m = mixer();
        m.schedule(0.0, vec![0.8]);
        let mut f = vec![0.9; 5];
        m.mix(0.0, &mut f);
        assert_eq!(f[0], 1.0);
    }

    #[test]
    fn stereo_gets_the_same_sample_on_both_channels() {
        let mut m = ChirpMixer::new(1000, 2);
        m.schedule(1.0, vec![0.5]);
        let mut f = vec![0.0; 6]; // 3 stereo frames at t = 0, 1, 2
        m.mix(0.0, &mut f);
        assert_eq!(f, vec![0.0, 0.0, 0.5, 0.5, 0.0, 0.0]);
    }

    #[test]
    fn two_chirps_play_in_order_and_idle_ends() {
        let mut m = mixer();
        m.schedule(2.0, vec![1.0]);
        m.schedule(8.0, vec![0.5]);
        let out = run(&mut m, 3);
        assert_eq!(out[2], 1.0);
        assert_eq!(out[8], 0.5);
        assert!(m.is_idle());
    }

    #[test]
    fn a_chirp_scheduled_for_later_keeps_the_mixer_busy() {
        let mut m = mixer();
        m.schedule(1000.0, vec![1.0]);
        assert!(!m.is_idle());
        run(&mut m, 2);
        assert!(!m.is_idle());
    }
}
