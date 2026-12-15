//! A delay line: the output is the input, `delay_ms` later.
//!
//! Why: a Bluetooth speaker that sounds 150 ms late must be fed 150 ms early
//! relative to a fast one. Each endpoint gets its own delay line.

use std::collections::VecDeque;

#[derive(Debug)]
pub struct DelayLine {
    q: VecDeque<f32>,
    channels: usize,
    rate: u32,
    delay_frames: usize,
    /// Frames still to drop from future input after a shrink found the queue too short.
    debt_frames: usize,
}

impl DelayLine {
    pub fn new(rate: u32, channels: usize, delay_ms: f64) -> Self {
        let _ = (rate, channels, delay_ms);
        todo!()
    }

    pub fn delay_ms(&self) -> f64 {
        todo!()
    }

    pub fn queued_frames(&self) -> usize {
        todo!()
    }

    /// Append interleaved samples (a whole number of frames).
    pub fn push(&mut self, interleaved: &[f32]) {
        let _ = interleaved;
        todo!()
    }

    /// Take `frames` frames; pads with silence if the line runs dry.
    pub fn pop(&mut self, frames: usize) -> Vec<f32> {
        let _ = frames;
        todo!()
    }

    /// Change the delay while playing. Growing inserts silence ahead of audio that has
    /// not been pushed yet; shrinking skips the oldest queued audio. Order is preserved.
    pub fn set_delay_ms(&mut self, ms: f64) {
        let _ = ms;
        todo!()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    // rate 1000 Hz mono: one frame is one millisecond, so expectations read as ms.
    fn line(delay_ms: f64) -> DelayLine {
        DelayLine::new(1000, 1, delay_ms)
    }
    fn ramp(from: i32, to: i32) -> Vec<f32> {
        (from..=to).map(|v| v as f32).collect()
    }

    #[test]
    fn delays_input_by_exactly_the_set_milliseconds() {
        let mut d = line(5.0);
        d.push(&ramp(1, 10));
        let mut expected = vec![0.0; 5];
        expected.extend(ramp(1, 10));
        assert_eq!(d.pop(15), expected);
        assert_eq!(d.delay_ms(), 5.0);
    }

    #[test]
    fn running_dry_gives_silence_not_a_panic() {
        let mut d = line(0.0);
        assert_eq!(d.pop(4), vec![0.0; 4]);
    }

    #[test]
    fn growing_the_delay_shifts_later_audio_by_exactly_the_added_time() {
        let mut d = line(2.0);
        d.push(&ramp(1, 4));
        assert_eq!(d.pop(2), vec![0.0, 0.0]);
        d.set_delay_ms(5.0); // +3 ms
        d.push(&ramp(5, 6));
        assert_eq!(
            d.pop(9),
            vec![1.0, 2.0, 3.0, 4.0, 0.0, 0.0, 0.0, 5.0, 6.0]
        );
    }

    #[test]
    fn shrinking_the_delay_skips_the_oldest_audio_and_keeps_order() {
        let mut d = line(5.0);
        d.push(&ramp(1, 10));
        d.set_delay_ms(2.0); // -3 ms
        let mut expected = vec![0.0; 2];
        expected.extend(ramp(1, 10));
        assert_eq!(d.pop(12), expected);
    }

    #[test]
    fn shrinking_more_than_is_queued_skips_the_rest_from_future_input() {
        let mut d = line(2.0);
        d.set_delay_ms(0.0);
        d.set_delay_ms(0.0);
        // queue is empty now; ask for a negative step through a larger shrink first
        let mut d = line(4.0);
        d.pop(4); // drain
        d.set_delay_ms(1.0); // wants to drop 3 but nothing is queued
        d.push(&ramp(1, 6));
        // the first 3 frames of new input are skipped, so 4,5,6 follow immediately
        assert_eq!(d.pop(3), ramp(4, 6));
    }

    #[test]
    fn stereo_frames_stay_paired() {
        let mut d = DelayLine::new(1000, 2, 1.0);
        d.push(&[1.0, -1.0, 2.0, -2.0]);
        assert_eq!(d.pop(3), vec![0.0, 0.0, 1.0, -1.0, 2.0, -2.0]);
    }
}
