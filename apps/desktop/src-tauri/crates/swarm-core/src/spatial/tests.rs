use super::*;
use crate::solver::Vec2;

fn dev(id: &str, x: f64, y: f64, active: bool) -> DevicePose {
    DevicePose {
        node_id: id.into(),
        position: Vec2::new(x, y),
        active,
        speaker_type: None,
    }
}
fn sound(x: f64, y: f64) -> SoundObject {
    SoundObject {
        id: "s".into(),
        position: Vec2::new(x, y),
        velocity: None,
    }
}
fn room() -> Vec<DevicePose> {
    vec![
        dev("a", 0.0, 0.0, true),
        dev("b", 4.0, 0.0, true),
        dev("c", 4.0, 3.0, true),
        dev("d", 0.0, 3.0, true),
    ]
}

#[test]
fn equal_power_is_conserved_within_one_percent() {
    let mix = render_spatial_mix(&sound(1.0, 1.0), &room(), &SpatialMixOptions::default());
    let gains: Vec<f64> = mix.iter().map(|m| m.gain).collect();
    assert!(
        (sum_squares(&gains) - 1.0).abs() < 0.01,
        "Σg² = {}",
        sum_squares(&gains)
    );
}

#[test]
fn nearest_device_is_loudest() {
    let mix = render_spatial_mix(&sound(0.2, 0.2), &room(), &SpatialMixOptions::default());
    let best = mix
        .iter()
        .max_by(|a, b| a.gain.partial_cmp(&b.gain).unwrap())
        .unwrap();
    assert_eq!(best.node_id, "a");
}

#[test]
fn floor_is_respected_when_feasible() {
    let opts = SpatialMixOptions {
        floor: 0.3,
        ..Default::default()
    };
    let mix = render_spatial_mix(&sound(0.0, 0.0), &room(), &opts);
    assert!(mix.iter().all(|m| m.gain >= 0.3 - 1e-9));
}

#[test]
fn floor_is_capped_for_many_devices() {
    let many: Vec<DevicePose> = (0..30)
        .map(|i| dev(&format!("n{i}"), i as f64, 0.0, true))
        .collect();
    let mix = render_spatial_mix(
        &sound(0.0, 0.0),
        &many,
        &SpatialMixOptions {
            floor: 0.3,
            ..Default::default()
        },
    );
    let gains: Vec<f64> = mix.iter().map(|m| m.gain).collect();
    let eff = (1.0 / 30f64.sqrt()) * 0.999;
    assert!(
        gains.iter().all(|g| *g >= eff - 1e-9),
        "effective floor 1/sqrt(N) held"
    );
    // Parity with the TS core (verified with bun): this one-sided cluster
    // leaves Σg² at 1.0924 because the floor wins over energy conservation.
    assert!((sum_squares(&gains) - 1.0924198116491353).abs() < 1e-9);
}

#[test]
fn inactive_devices_are_excluded_and_empty_is_empty() {
    let mut d = room();
    d[1].active = false;
    let mix = render_spatial_mix(&sound(0.0, 0.0), &d, &SpatialMixOptions::default());
    assert_eq!(mix.len(), 3);
    assert!(mix.iter().all(|m| m.node_id != "b"));
    assert!(render_spatial_mix(&sound(0.0, 0.0), &[], &SpatialMixOptions::default()).is_empty());
}

#[test]
fn delay_is_distance_over_speed_and_clamped() {
    let d = vec![dev("near", 3.43, 0.0, true), dev("far", 1000.0, 0.0, true)];
    let mix = render_spatial_mix(&sound(0.0, 0.0), &d, &SpatialMixOptions::default());
    assert!((mix[0].delay_ms - 10.0).abs() < 1e-9);
    assert_eq!(mix[1].delay_ms, 40.0);
}

#[test]
fn doppler_matches_ts_sign_convention() {
    // Parity with TS (verified with bun): a source moving toward the device
    // yields rate < 1 and moving away yields rate > 1. That is the inverse of
    // physical Doppler; kept identical on purpose, flagged for a TS fix.
    let d = vec![dev("a", 5.0, 0.0, true)];
    let opts = SpatialMixOptions {
        doppler: true,
        ..Default::default()
    };
    let mut s = sound(0.0, 0.0);
    s.velocity = Some(Vec2::new(-20.0, 0.0));
    let away = render_spatial_mix(&s, &d, &opts)[0].playback_rate;
    s.velocity = Some(Vec2::new(20.0, 0.0));
    let toward = render_spatial_mix(&s, &d, &opts)[0].playback_rate;
    assert!((away - 1.061919504643963).abs() < 1e-12, "{away}");
    assert!((toward - 0.9449035812672176).abs() < 1e-12, "{toward}");
    assert!((0.5..=2.0).contains(&away) && (0.5..=2.0).contains(&toward));
}

#[test]
fn pan_is_signed_by_side_and_bounded() {
    let d = vec![dev("l", -3.0, 0.0, true), dev("r", 3.0, 0.0, true)];
    let mix = render_spatial_mix(&sound(0.0, 0.0), &d, &SpatialMixOptions::default());
    assert!(mix[0].pan < -0.9 && mix[1].pan > 0.9);
}

#[test]
fn attenuation_follows_inverse_rolloff_and_clamps_near_zero() {
    assert!((distance_attenuation(2.0, 1.0, 1.0) - 0.5).abs() < 1e-12);
    assert!((distance_attenuation(0.0, 1.0, 1.0) - 10.0).abs() < 1e-12);
}

#[test]
fn floor_equal_power_empty_and_single() {
    assert!(apply_floor_equal_power(&[], 0.3).is_empty());
    let g = apply_floor_equal_power(&[0.7], 0.3);
    assert!((g[0] - 1.0).abs() < 1e-9);
}
