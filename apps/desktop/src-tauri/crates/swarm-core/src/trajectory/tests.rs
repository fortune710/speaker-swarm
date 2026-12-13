use super::*;
use crate::solver::Vec2;

fn state(x: f64, y: f64, vx: f64, vy: f64) -> TrajectoryState {
    TrajectoryState {
        position: Vec2::new(x, y),
        velocity: Vec2::new(vx, vy),
        energy: 1.0,
        alive: true,
    }
}

#[test]
fn friction_slows_and_energy_decays() {
    let s = step_trajectory(
        &state(0.0, 0.0, 4.0, 0.0),
        0.1,
        &TrajectoryOptions::default(),
    );
    assert!(s.velocity.x < 4.0 && s.velocity.x > 0.0);
    assert!(s.position.x > 0.0);
    assert!(s.energy < 1.0);
    assert!(s.alive);
}

#[test]
fn dead_trajectories_do_not_move() {
    let mut s = state(1.0, 1.0, 5.0, 5.0);
    s.alive = false;
    assert_eq!(step_trajectory(&s, 0.5, &TrajectoryOptions::default()), s);
}

#[test]
fn stops_when_slow_or_out_of_energy() {
    let s = step_trajectory(
        &state(0.0, 0.0, 0.01, 0.0),
        0.016,
        &TrajectoryOptions::default(),
    );
    assert!(!s.alive);
    assert_eq!(s.energy, 0.0);
}

#[test]
fn bounces_off_walls_with_restitution() {
    let o = TrajectoryOptions {
        bounds: Some(Bounds {
            min_x: 0.0,
            min_y: 0.0,
            max_x: 10.0,
            max_y: 10.0,
        }),
        friction: 0.0,
        ..Default::default()
    };
    let s = step_trajectory(&state(9.9, 5.0, 5.0, 0.0), 0.1, &o);
    assert!(s.velocity.x < 0.0);
    assert!((s.velocity.x + 5.0 * 0.85).abs() < 1e-9);
    assert!(s.position.x <= 10.0);
}

#[test]
fn stepping_is_deterministic() {
    let o = TrajectoryOptions::default();
    let a = step_trajectory(&state(1.0, 2.0, 3.0, 4.0), 0.033, &o);
    let b = step_trajectory(&state(1.0, 2.0, 3.0, 4.0), 0.033, &o);
    assert_eq!(a, b);
}

#[test]
fn launch_retargets_velocity_keeping_speed() {
    let s = launch_throw(
        &ThrowIntent {
            origin: Vec2::new(0.0, 0.0),
            velocity: Vec2::new(3.0, 4.0),
            target: Some(Vec2::new(0.0, 10.0)),
        },
        1.0,
    );
    assert!(s.velocity.x.abs() < 1e-12);
    assert!((s.velocity.y - 5.0).abs() < 1e-12);
    assert!(s.alive);
}

#[test]
fn swipe_maps_pixels_to_world_velocity() {
    let v = swipe_to_velocity(100.0, -50.0, 100.0, 0.01, 1.8);
    assert!((v.x - (100.0 * 0.01 / 0.1) * 1.8).abs() < 1e-9);
    assert!(v.y < 0.0);
    // dt floor at 16 ms
    let fast = swipe_to_velocity(10.0, 0.0, 1.0, 0.01, 1.0);
    assert!((fast.x - 10.0 * 0.01 / 0.016).abs() < 1e-9);
}

#[test]
fn flick_picks_forward_near_device_within_cone() {
    let devices = vec![
        ("front".to_string(), Vec2::new(5.0, 0.5)),
        ("behind".to_string(), Vec2::new(-5.0, 0.0)),
        ("side".to_string(), Vec2::new(0.0, 5.0)),
    ];
    let hit = flick_target_device(Vec2::new(0.0, 0.0), Vec2::new(1.0, 0.0), &devices, 35.0);
    assert_eq!(hit.as_deref(), Some("front"));
    assert_eq!(
        flick_target_device(
            Vec2::new(0.0, 0.0),
            Vec2::new(0.0, -1.0),
            &devices[..2],
            35.0
        ),
        None
    );
}
