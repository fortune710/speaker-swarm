use super::*;
use crate::solver::Vec2;
use crate::spatial::{DevicePose, SpeakerType};

fn devices() -> Vec<DevicePose> {
    [
        ("a", 0.0, 0.0),
        ("b", 4.0, 0.0),
        ("c", 4.0, 3.0),
        ("d", 0.0, 3.0),
    ]
    .iter()
    .map(|(id, x, y)| DevicePose {
        node_id: (*id).into(),
        position: Vec2::new(*x, *y),
        active: true,
        speaker_type: None,
    })
    .collect()
}

fn ctx<'a>(
    d: &'a [DevicePose],
    t: f64,
    epoch: f64,
    i: SurroundIntensity,
    s: SurroundSpeed,
    mix: f64,
) -> SurroundPresetContext<'a> {
    SurroundPresetContext {
        host_time_ms: t,
        epoch_host_ms: epoch,
        devices: d,
        intensity: i,
        speed: s,
        enable_mix: mix,
        energy: None,
    }
}

#[test]
fn documented_param_tables() {
    assert_eq!(
        intensity_params(SurroundIntensity::Subtle),
        IntensityParams {
            depth: 0.25,
            floor: 0.3
        }
    );
    assert_eq!(
        intensity_params(SurroundIntensity::Balanced),
        IntensityParams {
            depth: 0.5,
            floor: 0.25
        }
    );
    assert_eq!(
        intensity_params(SurroundIntensity::Dramatic),
        IntensityParams {
            depth: 0.85,
            floor: 0.2
        }
    );
    assert_eq!(speed_period_sec(SurroundSpeed::Slow), 24.0);
    assert_eq!(speed_period_sec(SurroundSpeed::Medium), 12.0);
    assert_eq!(speed_period_sec(SurroundSpeed::Dynamic), 6.0);
}

#[test]
fn noop_holds_at_centroid() {
    let d = devices();
    let s = sample_preset(
        SurroundPresetId::Noop,
        &ctx(
            &d,
            1000.0,
            0.0,
            SurroundIntensity::Subtle,
            SurroundSpeed::Medium,
            1.0,
        ),
    );
    assert!((s.position.x - 2.0).abs() < 1e-9 && (s.position.y - 1.5).abs() < 1e-9);
    assert_eq!(s.velocity, Vec2::new(0.0, 0.0));
}

#[test]
fn centroid_ignores_inactive_and_handles_empty() {
    let mut d = devices();
    d[0].active = false;
    let c = centroid(&d);
    assert!((c.x - 8.0 / 3.0).abs() < 1e-9);
    assert_eq!(centroid(&[]), Vec2::new(0.0, 0.0));
}

#[test]
fn drift_and_orbit_differ() {
    let d = devices();
    let c = ctx(
        &d,
        5000.0,
        0.0,
        SurroundIntensity::Balanced,
        SurroundSpeed::Medium,
        1.0,
    );
    let a = sample_preset(SurroundPresetId::GentleDrift, &c);
    let b = sample_preset(SurroundPresetId::RoomOrbit, &c);
    assert!((a.position.x - b.position.x).hypot(a.position.y - b.position.y) > 0.3);
}

#[test]
fn motion_phase_is_independent_of_enable_fade() {
    let d = devices();
    for id in [SurroundPresetId::GentleDrift, SurroundPresetId::RoomOrbit] {
        let full = sample_preset(
            id,
            &ctx(
                &d,
                602_250.0,
                1000.0,
                SurroundIntensity::Balanced,
                SurroundSpeed::Medium,
                1.0,
            ),
        );
        let fading = sample_preset(
            id,
            &ctx(
                &d,
                602_250.0,
                1000.0,
                SurroundIntensity::Balanced,
                SurroundSpeed::Medium,
                0.5,
            ),
        );
        assert_eq!(full, fading);
    }
}

#[test]
fn orbit_follows_hull_perimeter() {
    let d = devices();
    let hull = convex_hull(&d.iter().map(|x| x.position).collect::<Vec<_>>());
    assert!(hull.len() >= 4);
    let s = sample_preset(
        SurroundPresetId::RoomOrbit,
        &ctx(
            &d,
            0.0,
            0.0,
            SurroundIntensity::Dramatic,
            SurroundSpeed::Slow,
            1.0,
        ),
    );
    assert!(hull
        .iter()
        .any(|p| (p.x - s.position.x).hypot(p.y - s.position.y) < 1.5));
}

#[test]
fn convex_hull_drops_interior_points_and_handles_small_inputs() {
    let pts = [
        Vec2::new(0.0, 0.0),
        Vec2::new(4.0, 0.0),
        Vec2::new(4.0, 4.0),
        Vec2::new(0.0, 4.0),
        Vec2::new(2.0, 2.0),
    ];
    assert_eq!(convex_hull(&pts).len(), 4);
    assert_eq!(convex_hull(&pts[..1]), vec![pts[0]]);
    assert!(convex_hull(&[]).is_empty());
}

#[test]
fn toggle_ramps_over_500ms() {
    let mut e = SurroundEngine::default();
    e.set_enabled(true, 0.0);
    assert!(e.enable_mix(0.0).abs() < 1e-2);
    let mid = e.enable_mix(SURROUND_RAMP_MS / 2.0);
    assert!(mid > 0.2 && mid < 0.9);
    assert!((e.enable_mix(SURROUND_RAMP_MS) - 1.0).abs() < 1e-2);
}

#[test]
fn mid_ramp_reverse_continues_from_current_mix() {
    let mut e = SurroundEngine::default();
    e.set_enabled(true, 0.0);
    let mid = e.enable_mix(SURROUND_RAMP_MS / 2.0);
    e.set_enabled(false, SURROUND_RAMP_MS / 2.0);
    assert!((e.enable_mix(SURROUND_RAMP_MS / 2.0) - mid).abs() < 1e-2);
}

#[test]
fn epoch_zero_is_preserved_and_presets_move() {
    let d = devices();
    let mut e = SurroundEngine::default();
    e.set_preset(SurroundPresetId::GentleDrift);
    e.set_enabled(true, 0.0);
    assert_eq!(e.state().epoch_host_ms, Some(0.0));
    let a = e.tick(600.0, &d).sound_position;
    let b = e.tick(5000.0, &d).sound_position;
    assert!((a.x - b.x).hypot(a.y - b.y) > 0.05);
}

#[test]
fn disabled_engine_is_flat_equal_power() {
    let d = devices();
    let e = SurroundEngine::default();
    let f = e.tick(1000.0, &d);
    assert!(f.mixes.iter().all(|m| (m.gain - 0.5).abs() < 1e-12));
}

#[test]
fn subtle_orbit_never_drops_below_floor() {
    let d = devices();
    let mut e = SurroundEngine::default();
    e.set_intensity(SurroundIntensity::Subtle);
    e.set_preset(SurroundPresetId::RoomOrbit);
    e.set_enabled(true, 0.0);
    let mut t = 600.0;
    while t < 60_000.0 {
        let f = e.tick(t, &d);
        assert!(f.mixes.iter().all(|m| m.gain >= f.floor * 0.85), "t={t}");
        t += 50.0;
    }
}

#[test]
fn soak_30_devices_for_30_minutes_holds_effective_floor() {
    let many: Vec<DevicePose> = (0..30)
        .map(|i| DevicePose {
            node_id: format!("n{i}"),
            position: Vec2::new((i % 6) as f64 * 1.2, (i / 6) as f64 * 1.2),
            active: true,
            speaker_type: None,
        })
        .collect();
    let mut e = SurroundEngine::default();
    e.set_enabled(true, 0.0);
    let eff = intensity_params(SurroundIntensity::Subtle)
        .floor
        .min(0.999 / 30f64.sqrt());
    let mut t = 600.0;
    while t < 30.0 * 60.0 * 1000.0 {
        let f = e.tick(t, &many);
        assert!(
            f.mixes
                .iter()
                .all(|m| m.gain.is_finite() && m.gain >= eff * 0.85),
            "t={t}"
        );
        t += 500.0;
    }
}

fn typed(types: &[Option<SpeakerType>]) -> Vec<DevicePose> {
    types
        .iter()
        .enumerate()
        .map(|(i, t)| DevicePose {
            node_id: format!("n{i}"),
            position: Vec2::new(i as f64 * 1.5, (i % 2) as f64 * 2.0),
            active: true,
            speaker_type: *t,
        })
        .collect()
}

fn zone_engine() -> SurroundEngine {
    let mut e = SurroundEngine::default();
    e.set_preset(SurroundPresetId::ZoneSplit);
    e.set_enabled(true, 0.0);
    e
}

#[test]
fn zone_split_gives_bass_to_laptops_and_bluetooth_speakers_only() {
    use SpeakerType::*;
    let d = typed(&[
        Some(Laptop),
        Some(Phone),
        Some(BluetoothSpeaker),
        Some(Tablet),
    ]);
    let f = zone_engine().tick(5000.0, &d);
    let low: Vec<f64> = f.mixes.iter().map(|m| m.low_gain.unwrap()).collect();
    let want = 1.0 / 2f64.sqrt();
    assert!((low[0] - want).abs() < 1e-12 && (low[2] - want).abs() < 1e-12);
    assert_eq!(low[1], 0.0);
    assert_eq!(low[3], 0.0);
}

#[test]
fn zone_split_falls_back_to_everyone_playing_bass_when_nobody_can() {
    use SpeakerType::*;
    let d = typed(&[Some(Phone), Some(Tablet), None]);
    let f = zone_engine().tick(5000.0, &d);
    let want = 1.0 / 3f64.sqrt();
    for m in &f.mixes {
        assert!((m.low_gain.unwrap() - want).abs() < 1e-12);
    }
}

#[test]
fn zone_split_high_band_carries_the_moving_gain_and_other_presets_have_no_bands() {
    use SpeakerType::*;
    let d = typed(&[Some(Laptop), Some(Phone), Some(Phone)]);
    let f = zone_engine().tick(5000.0, &d);
    for m in &f.mixes {
        assert_eq!(m.high_gain, Some(m.gain));
    }
    let mut e = SurroundEngine::default();
    e.set_preset(SurroundPresetId::GentleDrift);
    e.set_enabled(true, 0.0);
    let f = e.tick(5000.0, &d);
    assert!(f
        .mixes
        .iter()
        .all(|m| m.low_gain.is_none() && m.high_gain.is_none()));
}

#[test]
fn zone_split_motion_matches_gentle_drift() {
    let d = devices();
    let c = ctx(
        &d,
        7300.0,
        1000.0,
        SurroundIntensity::Balanced,
        SurroundSpeed::Medium,
        1.0,
    );
    assert_eq!(
        sample_preset(SurroundPresetId::ZoneSplit, &c),
        sample_preset(SurroundPresetId::GentleDrift, &c)
    );
}

fn dist(a: Vec2, b: Vec2) -> f64 {
    ((a.x - b.x).powi(2) + (a.y - b.y).powi(2)).sqrt()
}

fn energy_engine(i: SurroundIntensity, s: SurroundSpeed) -> SurroundEngine {
    let mut e = SurroundEngine::default();
    e.set_preset(SurroundPresetId::EnergyReactive);
    e.set_intensity(i);
    e.set_speed(s);
    e.set_enabled(true, 0.0);
    e
}

fn energy(level: f64, beat_count: u64) -> Option<EnergyState> {
    Some(EnergyState { level, beat_count })
}

#[test]
fn energy_reactive_rests_in_the_middle_in_silence_or_without_a_reading() {
    let d = devices();
    let centre = Vec2::new(2.0, 1.5);
    let e = energy_engine(SurroundIntensity::Balanced, SurroundSpeed::Medium);
    for en in [None, energy(0.0, 0)] {
        let f = e.tick_with_energy(5000.0, &d, en);
        assert!(dist(f.sound_position, centre) < 1e-6);
    }
}

#[test]
fn energy_reactive_hands_the_emphasis_to_the_next_speaker_on_each_beat() {
    let d = devices();
    let e = energy_engine(SurroundIntensity::Dramatic, SurroundSpeed::Medium);
    let nearest = |beat: u64| {
        let f = e.tick_with_energy(5000.0, &d, energy(1.0, beat));
        d.iter()
            .min_by(|a, b| {
                dist(f.sound_position, a.position)
                    .partial_cmp(&dist(f.sound_position, b.position))
                    .unwrap()
            })
            .unwrap()
            .node_id
            .clone()
    };
    let seq: Vec<String> = (0..5).map(nearest).collect();
    assert_eq!(seq[0], "a");
    assert_eq!(seq[1], "b");
    assert_eq!(seq[2], "c");
    assert_eq!(seq[3], "d");
    assert_eq!(seq[4], seq[0]);
}

#[test]
fn energy_reactive_reach_grows_with_level_and_intensity() {
    let d = devices();
    let centre = Vec2::new(2.0, 1.5);
    let far = |i, level| {
        let e = energy_engine(i, SurroundSpeed::Medium);
        dist(
            e.tick_with_energy(5000.0, &d, energy(level, 1))
                .sound_position,
            centre,
        )
    };
    assert!(far(SurroundIntensity::Balanced, 0.2) < far(SurroundIntensity::Balanced, 0.6));
    assert!(far(SurroundIntensity::Balanced, 0.6) < far(SurroundIntensity::Balanced, 1.0));
    assert!(far(SurroundIntensity::Subtle, 0.8) < far(SurroundIntensity::Balanced, 0.8));
    assert!(far(SurroundIntensity::Balanced, 0.8) < far(SurroundIntensity::Dramatic, 0.8));
}
