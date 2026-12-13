use super::*;
use crate::CoreError;

fn lcg(seed: &mut u64) -> f64 {
    *seed = seed
        .wrapping_mul(6364136223846793005)
        .wrapping_add(1442695040888963407);
    ((*seed >> 11) as f64) / ((1u64 << 53) as f64)
}

#[test]
fn next_pow2_rounds_up() {
    assert_eq!(next_pow2(1), 1);
    assert_eq!(next_pow2(5), 8);
    assert_eq!(next_pow2(1024), 1024);
    assert_eq!(next_pow2(1025), 2048);
}

#[test]
fn fft_rejects_non_power_of_two() {
    assert_eq!(Fft::new(12).err(), Some(CoreError::FftSize));
    assert_eq!(Fft::new(1).err(), Some(CoreError::FftSize));
}

#[test]
fn fft_roundtrip_is_identity() {
    let n = 256;
    let fft = Fft::new(n).unwrap();
    let mut seed = 7u64;
    let orig: Vec<f64> = (0..n).map(|_| lcg(&mut seed) - 0.5).collect();
    let mut re = orig.clone();
    let mut im = vec![0.0; n];
    fft.forward(&mut re, &mut im);
    fft.inverse(&mut re, &mut im);
    for i in 0..n {
        assert!((re[i] - orig[i]).abs() < 1e-12);
        assert!(im[i].abs() < 1e-12);
    }
}

#[test]
fn fft_of_impulse_is_flat_and_of_sine_peaks_at_bin() {
    let n = 64;
    let fft = Fft::new(n).unwrap();
    let mut re = vec![0.0; n];
    let mut im = vec![0.0; n];
    re[0] = 1.0;
    fft.forward(&mut re, &mut im);
    assert!(re.iter().all(|v| (v - 1.0).abs() < 1e-12));

    let mut re: Vec<f64> = (0..n)
        .map(|i| (2.0 * std::f64::consts::PI * 5.0 * i as f64 / n as f64).sin())
        .collect();
    let mut im = vec![0.0; n];
    fft.forward(&mut re, &mut im);
    let mag: Vec<f64> = (0..n).map(|i| re[i].hypot(im[i])).collect();
    let peak = (0..n / 2)
        .max_by(|&a, &b| mag[a].partial_cmp(&mag[b]).unwrap())
        .unwrap();
    assert_eq!(peak, 5);
}

#[test]
fn log_sweep_is_deterministic_and_faded() {
    let spec = default_chirp_spec();
    let a = render_chirp(&spec, 48_000.0);
    let b = render_chirp(&spec, 48_000.0);
    assert_eq!(a, b);
    assert_eq!(a.len(), (0.3_f64 * 48_000.0).round() as usize);
    assert!(a[0].abs() < 1e-6, "starts faded in");
    assert!(a.last().unwrap().abs() < 1e-3, "ends faded out");
    assert!(a.iter().all(|v| v.abs() <= spec.amplitude as f32 + 1e-6));
}

#[test]
fn golay_pair_autocorrelations_cancel_sidelobes() {
    let spec = ChirpSpec {
        kind: ChirpKind::Golay,
        f0: 0.0,
        f1: 0.0,
        duration_ms: 0.0,
        fade_ms: 0.0,
        amplitude: 1.0,
        golay_order: Some(5),
    };
    let (a, b) = render_golay(&spec, 48_000.0, 4);
    assert_eq!(a.len(), 32 * 4);
    assert_eq!(b.len(), a.len());
    // Complementary property: autocorr(a) + autocorr(b) has a single spike.
    let mut sig_a = vec![0.0f32; a.len() * 4];
    sig_a[100..100 + a.len()].copy_from_slice(&a);
    let mut sig_b = vec![0.0f32; a.len() * 4];
    sig_b[100..100 + b.len()].copy_from_slice(&b);
    let ca = MatchedFilter::new(&a, None).unwrap().correlate_full(&sig_a);
    let cb = MatchedFilter::new(&b, None).unwrap().correlate_full(&sig_b);
    let corr: Vec<f64> = ca.iter().zip(&cb).map(|(x, y)| x + y).collect();
    let peak = corr[100].abs();
    let max_side = corr
        .iter()
        .enumerate()
        .filter(|(i, _)| (*i as i64 - 100).abs() > 4)
        .map(|(_, v)| v.abs())
        .fold(0.0, f64::max);
    assert!(
        peak > 100.0 * max_side.max(1e-9),
        "peak {peak} side {max_side}"
    );
    // correlate_golay sums both correlations at the same lags (TS behaviour).
    let summed = correlate_golay(&sig_a, &a, &b);
    assert_eq!(summed.len(), sig_a.len());
}

#[test]
fn matched_filter_finds_known_delay() {
    let tpl = render_chirp(&default_chirp_spec(), 48_000.0);
    let mut sig = vec![0.0f32; 24_000];
    sig[3_000..3_000 + tpl.len()].copy_from_slice(&tpl);
    let corr = MatchedFilter::new(&tpl, None).unwrap().correlate_full(&sig);
    let peak = pick_first_strong_peak(&corr, PeakOptions::default()).unwrap();
    assert!(
        (peak.refined_index - 3_000.0).abs() < 0.5,
        "got {}",
        peak.refined_index
    );
}

#[test]
fn matched_filter_block_process_matches_full() {
    let tpl: Vec<f32> = (0..64).map(|i| ((i as f32) * 0.3).sin()).collect();
    let mut mf = MatchedFilter::new(&tpl, None).unwrap();
    let hop = mf.hop();
    let mut sig = vec![0.0f32; hop * 3];
    sig[hop + 10..hop + 10 + tpl.len()].copy_from_slice(&tpl);
    let full = MatchedFilter::new(&tpl, None).unwrap().correlate_full(&sig);
    let mut best = (0usize, 0.0f64);
    for b in 0..3 {
        let out = mf.process(&sig[b * hop..(b + 1) * hop]).unwrap().to_vec();
        for (i, v) in out.iter().enumerate() {
            // overlap-save output lags the block by (template-1) samples
            if v.abs() > best.1 {
                best = (b * hop + i, v.abs());
            }
        }
    }
    let full_peak = full
        .iter()
        .enumerate()
        .max_by(|a, b| a.1.abs().partial_cmp(&b.1.abs()).unwrap())
        .unwrap()
        .0;
    assert!((best.0 as i64 - full_peak as i64).abs() <= tpl.len() as i64);
}

#[test]
fn matched_filter_validates_sizes() {
    let tpl = vec![1.0f32; 100];
    assert_eq!(
        MatchedFilter::new(&tpl, Some(64)).err(),
        Some(CoreError::FftTooSmall)
    );
    let mut mf = MatchedFilter::new(&tpl, None).unwrap();
    assert!(matches!(
        mf.process(&[0.0; 3]),
        Err(CoreError::BlockLength(_))
    ));
}

#[test]
fn peak_picker_prefers_first_arrival_over_later_stronger_echo() {
    let mut corr = vec![0.0f64; 1000];
    corr[200] = 0.6; // direct
    corr[199] = 0.2;
    corr[201] = 0.2;
    corr[500] = 1.0; // echo, stronger
    let p = pick_first_strong_peak(&corr, PeakOptions::default()).unwrap();
    assert_eq!(p.index, 200);
}

#[test]
fn peak_picker_returns_none_for_silence() {
    assert!(pick_first_strong_peak(&vec![0.0; 128], PeakOptions::default()).is_none());
}

#[test]
fn parabolic_refine_matches_ts_formula_and_is_clamped() {
    // NOTE: mirrors packages/core dsp/peaks.ts exactly, including its sign
    // convention (delta = (y0 - y2) / (2 * (2*y1 - y0 - y2))), which moves the
    // estimate away from the larger neighbour. Parity is the contract here.
    let corr = [0.0, 0.8, 1.0, 0.9, 0.0];
    let expected = 2.0 + ((0.8 - 0.9) / (2.0 * (2.0 * 1.0 - 0.8 - 0.9)));
    assert!((parabolic_refine(&corr, 2) - expected).abs() < 1e-15);
    assert_eq!(parabolic_refine(&corr, 0), 0.0);
    assert_eq!(parabolic_refine(&corr, 4), 4.0);
    // clamp to +-0.5
    let steep = [0.0, 0.0, 1.0, 0.99, 0.0];
    assert!((parabolic_refine(&steep, 2) - 2.0).abs() <= 0.5);
}

#[test]
fn toa_combines_frame_offset_and_emit_time() {
    let peak = PeakResult {
        index: 100,
        refined_index: 100.5,
        value: 1.0,
        noise_floor: 0.01,
    };
    let r = toa_from_peak(&peak, 48_000.0, 4_800.0, 0.05);
    assert!((r.toa_samples - 4_900.5).abs() < 1e-12);
    assert!((r.toa_sec - 4_900.5 / 48_000.0).abs() < 1e-12);
    assert!((r.tdoa_sec - (r.toa_sec - 0.05)).abs() < 1e-12);
}

#[test]
fn confidence_high_for_clean_peak_low_for_noise() {
    let mut clean = vec![0.001f64; 512];
    clean[256] = 1.0;
    let p = pick_first_strong_peak(&clean, PeakOptions::default()).unwrap();
    let c = confidence_from_peak(&clean, &p, ConfidenceOptions::default());
    assert!(c.accepted && c.score > 0.8, "score {}", c.score);

    let mut seed = 3u64;
    let noisy: Vec<f64> = (0..512).map(|_| lcg(&mut seed) - 0.5).collect();
    let p = pick_first_strong_peak(&noisy, PeakOptions::default()).unwrap();
    let c = confidence_from_peak(&noisy, &p, ConfidenceOptions::default());
    assert!(!c.accepted, "score {}", c.score);
}

#[test]
fn aggregate_uses_median_and_scaled_mad_and_drops_nonfinite() {
    let a = aggregate_toas(&[1.0, 1.1, 0.9, f64::NAN, 5.0]);
    assert_eq!(a.count, 4);
    assert!((a.median_toa_sec - 1.05).abs() < 1e-12);
    assert!(a.mad_spread_sec > 0.0);
    assert_eq!(aggregate_toas(&[]).median_toa_sec, 0.0);
}

#[test]
fn variance_is_sample_variance() {
    assert_eq!(variance(&[1.0]), 0.0);
    assert!((variance(&[1.0, 2.0, 3.0, 4.0]) - 5.0 / 3.0).abs() < 1e-12);
}
