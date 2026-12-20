use swarm_capture::packetizer::{decode_wire, Packetizer};
use swarm_capture::streams::{
    wire_stream_kind, DualEncoder, StreamKind, BLUETOOTH_BITRATE, NORMAL_BITRATE,
};
use swarm_capture::{CHANNELS, FRAME_SAMPLES, SAMPLE_RATE};

/// Loud, busy audio so the encoder uses its whole budget.
fn music(frames: usize) -> Vec<f32> {
    let mut v = Vec::with_capacity(frames * CHANNELS);
    let mut x = 1u32;
    for i in 0..frames {
        x = x.wrapping_mul(1664525).wrapping_add(1013904223);
        let noise = ((x >> 16) as f32 / 32768.0 - 1.0) * 0.1;
        let t = i as f32 / SAMPLE_RATE as f32;
        let s = 0.3 * (2.0 * std::f32::consts::PI * 440.0 * t).sin()
            + 0.2 * (2.0 * std::f32::consts::PI * 1870.0 * t).sin()
            + noise;
        v.push(s);
        v.push(s * 0.9);
    }
    v
}

fn frames(n: usize) -> Vec<swarm_capture::packetizer::Frame> {
    let mut p = Packetizer::new();
    p.push(&music(n * FRAME_SAMPLES), 1000.0)
}

#[test]
fn the_bitrates_are_128_and_64_kbps() {
    assert_eq!(NORMAL_BITRATE, 128_000);
    assert_eq!(BLUETOOTH_BITRATE, 64_000);
    assert_eq!(StreamKind::LowRate.bitrate(), 64_000);
}

#[test]
fn the_low_rate_stream_honours_64_kbps_and_is_smaller_than_the_normal_one() {
    let mut enc = DualEncoder::new(true).unwrap();
    let (mut normal, mut low) = (vec![], vec![]);
    for f in frames(100) {
        for (k, bytes) in enc.wire_packets(&f, 0.0) {
            let n = decode_wire(&bytes).unwrap().payload.len();
            match k {
                StreamKind::Normal => normal.push(n),
                StreamKind::LowRate => low.push(n),
            }
        }
    }
    assert_eq!((normal.len(), low.len()), (100, 100));
    let avg = |v: &[usize]| v[20..].iter().sum::<usize>() as f32 / (v.len() - 20) as f32;
    // 64 kbps = 160 bytes per 20 ms (±15%), 128 kbps = 320 bytes.
    assert!(
        (136.0..=184.0).contains(&avg(&low)),
        "low avg {}",
        avg(&low)
    );
    assert!(
        (272.0..=368.0).contains(&avg(&normal)),
        "normal avg {}",
        avg(&normal)
    );
    assert!(avg(&low) < avg(&normal) * 0.7);
}

#[test]
fn both_streams_keep_the_20_ms_cadence_with_matching_seq_and_time() {
    let mut enc = DualEncoder::new(true).unwrap();
    let mut by_kind: [Vec<_>; 2] = [vec![], vec![]];
    for f in frames(30) {
        for (k, bytes) in enc.wire_packets(&f, 250.0) {
            by_kind[k as usize].push(decode_wire(&bytes).unwrap());
        }
    }
    let [normal, low] = by_kind;
    assert_eq!(normal.len(), 30);
    assert_eq!(low.len(), 30);
    for (i, (n, l)) in normal.iter().zip(&low).enumerate() {
        assert_eq!(n.seq, l.seq);
        assert_eq!(n.sample_index, l.sample_index);
        assert_eq!(n.capture_host_ms, l.capture_host_ms);
        if i > 0 {
            assert_eq!(l.seq, low[i - 1].seq + 1);
            assert_eq!(
                l.sample_index - low[i - 1].sample_index,
                FRAME_SAMPLES as f64
            );
            assert!((l.capture_host_ms - low[i - 1].capture_host_ms - 20.0).abs() < 1e-6);
        }
    }
    assert!(
        (low[0].capture_host_ms - 1250.0).abs() < 1e-6,
        "offset applied"
    );
}

#[test]
fn only_low_rate_packets_carry_the_low_rate_flag() {
    let mut enc = DualEncoder::new(true).unwrap();
    for f in frames(5) {
        for (k, bytes) in enc.wire_packets(&f, 0.0) {
            assert_eq!(wire_stream_kind(&bytes), Some(k));
            assert_eq!(bytes[3] & 2 != 0, k == StreamKind::LowRate);
            decode_wire(&bytes).expect("old receivers still parse both");
        }
    }
    assert_eq!(wire_stream_kind(&[1, 2, 3]), None);
    assert_eq!(wire_stream_kind(&[]), None);
}

#[test]
fn silence_frames_are_silent_in_both_streams() {
    let mut p = Packetizer::new();
    p.ensure_anchor(0.0);
    let mut enc = DualEncoder::new(true).unwrap();
    let silent = {
        let mut f = frames(1).remove(0);
        f.silence = true;
        f
    };
    let _ = &mut p;
    let out = enc.wire_packets(&silent, 0.0);
    assert_eq!(out.len(), 2);
    for (k, bytes) in out {
        let w = decode_wire(&bytes).unwrap();
        assert!(w.silence && w.payload.is_empty());
        assert_eq!(wire_stream_kind(&bytes), Some(k));
    }
}

#[test]
fn the_low_rate_stream_is_off_until_asked_and_can_be_toggled() {
    let mut enc = DualEncoder::new(false).unwrap();
    let f = frames(3);
    assert_eq!(enc.wire_packets(&f[0], 0.0).len(), 1);
    enc.set_low_rate(true).unwrap();
    assert_eq!(enc.wire_packets(&f[1], 0.0).len(), 2);
    enc.set_low_rate(false).unwrap();
    let out = enc.wire_packets(&f[2], 0.0);
    assert_eq!(out.len(), 1);
    assert_eq!(out[0].0, StreamKind::Normal);
}
