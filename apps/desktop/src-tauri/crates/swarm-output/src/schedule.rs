//! The playout rule: frame n plays at `captureHostMs + D - offset`.
//!
//! `D` is the shared playout delay (ADR 0003). `offset` is how late a given
//! endpoint sounds, so a slow Bluetooth speaker is fed earlier by that amount.

use crate::OutputError;

/// How long to hold a frame for one endpoint, in ms, or `None` if it is already late.
pub fn endpoint_delay_ms(
    capture_host_ms: f64,
    now_host_ms: f64,
    playout_delay_ms: f64,
    offset_ms: f64,
) -> Option<f64> {
    let _ = (capture_host_ms, now_host_ms, playout_delay_ms, offset_ms);
    todo!()
}

/// Smallest shared playout delay that can accommodate every endpoint, with headroom
/// for the frame's age and jitter.
pub fn min_playout_delay_ms(offsets_ms: &[f64], headroom_ms: f64) -> f64 {
    let _ = (offsets_ms, headroom_ms);
    todo!()
}

pub fn check_offset(offset_ms: f64, playout_delay_ms: f64, headroom_ms: f64) -> Result<(), OutputError> {
    let _ = (offset_ms, playout_delay_ms, headroom_ms);
    todo!()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_fast_endpoint_waits_the_full_playout_delay_minus_the_frames_age() {
        // captured at 1000, now 1010, D 250, no offset: 240 ms to go.
        assert_eq!(endpoint_delay_ms(1000.0, 1010.0, 250.0, 0.0), Some(240.0));
    }

    #[test]
    fn a_slow_endpoint_is_fed_earlier_by_its_offset() {
        assert_eq!(endpoint_delay_ms(1000.0, 1010.0, 250.0, 180.0), Some(60.0));
    }

    #[test]
    fn a_frame_that_is_already_late_for_this_endpoint_is_reported() {
        assert_eq!(endpoint_delay_ms(1000.0, 1010.0, 250.0, 300.0), None);
    }

    #[test]
    fn minimum_playout_delay_covers_the_slowest_endpoint_plus_headroom() {
        assert_eq!(min_playout_delay_ms(&[40.0, 180.0, 120.0], 30.0), 210.0);
        assert_eq!(min_playout_delay_ms(&[], 30.0), 30.0);
    }

    #[test]
    fn an_offset_beyond_the_playout_delay_says_how_much_to_raise_it() {
        assert!(check_offset(100.0, 250.0, 30.0).is_ok());
        match check_offset(240.0, 250.0, 30.0) {
            Err(OutputError::OffsetTooLarge { needed_ms, .. }) => assert_eq!(needed_ms, 270.0),
            other => panic!("expected OffsetTooLarge, got {other:?}"),
        }
    }
}
