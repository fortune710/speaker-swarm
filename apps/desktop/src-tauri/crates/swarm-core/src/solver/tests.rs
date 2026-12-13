use super::*;
use crate::testutil::Mulberry32;
use std::collections::HashMap;

fn dist(a: Vec2, b: Vec2) -> f64 {
    (a.x - b.x).hypot(a.y - b.y)
}

fn ids(n: usize) -> Vec<String> {
    (0..n).map(|i| format!("n{i}")).collect()
}

fn m(a: &str, b: &str, meters: f64, conf: f64) -> PairMeasurement {
    PairMeasurement {
        from_id: a.into(),
        to_id: b.into(),
        delay_ms: meters_to_delay_ms(meters, 20.0),
        distance_m: None,
        confidence: conf,
    }
}

fn input(node_ids: Vec<String>, measurements: Vec<PairMeasurement>) -> SolverInput {
    SolverInput {
        node_ids,
        measurements,
        manual_overrides: HashMap::new(),
        options: SolveOptions::default(),
    }
}

// --- speed of sound -------------------------------------------------------

#[test]
fn speed_of_sound_at_20c() {
    assert!((speed_of_sound_ms(20.0) - 343.42).abs() < 1e-9);
    assert!((speed_of_sound_ms(0.0) - 331.3).abs() < 1e-9);
}

#[test]
fn delay_and_meters_roundtrip() {
    let ms = meters_to_delay_ms(3.5, 25.0);
    assert!((delay_ms_to_meters(ms, 25.0) - 3.5).abs() < 1e-12);
}

// --- distance matrix ------------------------------------------------------

#[test]
fn matrix_is_symmetric_with_zero_diagonal_and_nan_for_missing() {
    let r = build_distance_matrix(&ids(3), &[m("n0", "n1", 2.0, 1.0)], 20.0);
    assert_eq!(r.distances[0][0], 0.0);
    assert!((r.distances[0][1] - 2.0).abs() < 1e-9);
    assert_eq!(r.distances[0][1], r.distances[1][0]);
    assert!(r.distances[0][2].is_nan());
    assert_eq!(r.edges.len(), 1);
}

#[test]
fn matrix_confidence_weights_redundant_measurements_and_skips_bad() {
    let r = build_distance_matrix(
        &ids(2),
        &[
            m("n0", "n1", 2.0, 1.0),
            m("n1", "n0", 4.0, 0.0), // zero weight: ignored
            m("n0", "n1", 3.0, 1.0),
            m("n0", "ghost", 9.0, 1.0), // unknown node: ignored
        ],
        20.0,
    );
    assert!((r.distances[0][1] - 2.5).abs() < 1e-9);
    assert!((r.weights[0][1] - 2.0).abs() < 1e-12);
}

#[test]
fn matrix_prefers_explicit_distance() {
    let mut meas = m("n0", "n1", 2.0, 1.0);
    meas.distance_m = Some(7.0);
    let r = build_distance_matrix(&ids(2), &[meas], 20.0);
    assert_eq!(r.distances[0][1], 7.0);
}

// --- mds ------------------------------------------------------------------

#[test]
fn mds_recovers_square_pairwise_distances() {
    let pts: [(f64, f64); 4] = [(0.0, 0.0), (3.0, 0.0), (3.0, 3.0), (0.0, 3.0)];
    let d: Vec<Vec<f64>> = pts
        .iter()
        .map(|a| pts.iter().map(|b| (a.0 - b.0).hypot(a.1 - b.1)).collect())
        .collect();
    let out = classical_mds(&d, 2);
    for i in 0..4 {
        for j in 0..4 {
            assert!((dist(out[i], out[j]) - d[i][j]).abs() < 0.05, "{i},{j}");
        }
    }
}

#[test]
fn mds_trivial_sizes() {
    assert!(classical_mds(&[], 2).is_empty());
    assert_eq!(classical_mds(&[vec![0.0]], 2), vec![Vec2::new(0.0, 0.0)]);
}

// --- refine ---------------------------------------------------------------

#[test]
fn huber_weight_is_one_inside_delta_and_decays_outside() {
    assert_eq!(huber_weight(0.1, 0.35), 1.0);
    assert!((huber_weight(-0.7, 0.35) - 0.5).abs() < 1e-12);
}

#[test]
fn refine_reduces_residual_and_respects_locks() {
    let edges = vec![
        DistanceEdge {
            i: 0,
            j: 1,
            distance_m: 2.0,
            weight: 1.0,
        },
        DistanceEdge {
            i: 0,
            j: 2,
            distance_m: 2.0,
            weight: 1.0,
        },
        DistanceEdge {
            i: 1,
            j: 2,
            distance_m: 2.0,
            weight: 1.0,
        },
    ];
    let start = vec![
        Vec2::new(0.0, 0.0),
        Vec2::new(1.5, 0.2),
        Vec2::new(0.7, 1.2),
    ];
    let (pos, med) = refine_layout(&start, &edges, &RefineOptions::default());
    assert!(med < 0.01, "median residual {med}");
    assert!((dist(pos[0], pos[1]) - 2.0).abs() < 0.02);

    let mut opts = RefineOptions::default();
    opts.locked.insert(0);
    opts.locked.insert(1);
    let (pos, _) = refine_layout(&start, &edges, &opts);
    assert_eq!(pos[0], start[0]);
    assert_eq!(pos[1], start[1]);
}

#[test]
fn refine_without_edges_is_identity() {
    let start = vec![Vec2::new(1.0, 2.0)];
    let (pos, med) = refine_layout(&start, &[], &RefineOptions::default());
    assert_eq!(pos, start);
    assert_eq!(med, 0.0);
}

// --- layout solver --------------------------------------------------------

#[test]
fn solver_fallbacks() {
    let r = solve_layout(&input(vec![], vec![]));
    assert_eq!(r.mode, SolveMode::Empty);
    assert!(r.nodes.is_empty());

    let r = solve_layout(&input(vec!["a".into()], vec![]));
    assert_eq!(r.mode, SolveMode::Point);
    assert_eq!(r.nodes[0].position, Vec2::new(0.0, 0.0));

    let r = solve_layout(&input(
        vec!["a".into(), "b".into()],
        vec![m("a", "b", 2.0, 1.0)],
    ));
    assert_eq!(r.mode, SolveMode::Line);
    assert!((r.nodes[0].position.x - 0.0).abs() < 1e-5);
    assert!((r.nodes[1].position.x - 2.0).abs() < 0.1);
}

#[test]
fn solver_honours_manual_overrides() {
    let mut inp = input(
        vec!["a".into(), "b".into(), "c".into()],
        vec![
            m("a", "b", 2.0, 1.0),
            m("a", "c", 2.0, 1.0),
            m("b", "c", 2.0, 1.0),
        ],
    );
    inp.manual_overrides.insert("a".into(), Vec2::new(5.0, 5.0));
    let r = solve_layout(&inp);
    let a = r.nodes.iter().find(|n| n.node_id == "a").unwrap();
    assert_eq!(a.position, Vec2::new(5.0, 5.0));
    assert!(a.manual_override);
}

fn synthetic(truth: &[(String, Vec2)], noise_m: f64, rng: &mut Mulberry32) -> Vec<PairMeasurement> {
    let mut out = Vec::new();
    for i in 0..truth.len() {
        for j in (i + 1)..truth.len() {
            let d = dist(truth[i].1, truth[j].1) + (rng.next_f64() - 0.5) * 2.0 * noise_m;
            let conf = 0.7 + rng.next_f64() * 0.3;
            out.push(m(&truth[i].0, &truth[j].0, d.max(0.01), conf));
            if rng.next_f64() < 0.1 {
                out.push(m(&truth[j].0, &truth[i].0, (d + 2.0).max(0.01), 0.2));
            }
        }
    }
    out
}

/// Pairwise-distance error between solved and truth (rigid/mirror invariant).
fn pairwise_error(truth: &[(String, Vec2)], solved: &SolveResult) -> Vec<f64> {
    let mut errs = Vec::new();
    for i in 0..truth.len() {
        for j in (i + 1)..truth.len() {
            let a = solved
                .nodes
                .iter()
                .find(|n| n.node_id == truth[i].0)
                .unwrap()
                .position;
            let b = solved
                .nodes
                .iter()
                .find(|n| n.node_id == truth[j].0)
                .unwrap()
                .position;
            errs.push((dist(a, b) - dist(truth[i].1, truth[j].1)).abs());
        }
    }
    errs
}

#[test]
fn solver_accuracy_over_randomized_rooms() {
    let mut errors = Vec::new();
    for trial in 0..60u32 {
        let mut rng = Mulberry32::new(1000 + trial);
        let n = 3 + (rng.next_f64() * 13.0) as usize;
        let truth: Vec<(String, Vec2)> = (0..n)
            .map(|i| {
                (
                    format!("n{i}"),
                    Vec2::new(rng.next_f64() * 10.0, rng.next_f64() * 10.0),
                )
            })
            .collect();
        let meas = synthetic(&truth, 0.08, &mut rng);
        let res = solve_layout(&input(truth.iter().map(|t| t.0.clone()).collect(), meas));
        assert_eq!(res.mode, SolveMode::Mds);
        errors.extend(pairwise_error(&truth, &res));
    }
    errors.sort_by(|a, b| a.partial_cmp(b).unwrap());
    let median = errors[errors.len() / 2];
    assert!(median <= 0.25, "median pairwise error {median}");
}

#[test]
fn transform_rotates_and_flips() {
    let nodes = vec![LayoutNode {
        node_id: "a".into(),
        position: Vec2::new(1.0, 0.0),
        uncertainty_m: 0.1,
        calibrated: true,
        manual_override: false,
    }];
    let out = apply_layout_transform(
        &nodes,
        LayoutTransform {
            rotation_rad: std::f64::consts::FRAC_PI_2,
            flip_x: true,
            flip_y: false,
        },
    );
    assert!((out[0].position.x - 0.0).abs() < 1e-12);
    assert!((out[0].position.y - 1.0).abs() < 1e-12);
}

#[test]
fn merge_overrides_replaces_positions() {
    let nodes = vec![LayoutNode {
        node_id: "a".into(),
        position: Vec2::new(1.0, 1.0),
        uncertainty_m: 0.1,
        calibrated: true,
        manual_override: false,
    }];
    let mut manuals = HashMap::new();
    manuals.insert("a".to_string(), Vec2::new(9.0, 9.0));
    let out = merge_manual_overrides(nodes, &manuals);
    assert_eq!(out[0].position, Vec2::new(9.0, 9.0));
    assert!(out[0].manual_override);
}

// --- latency --------------------------------------------------------------

#[test]
fn trim_clamps_and_snaps_like_js_round() {
    assert_eq!(clamp_trim(80.0), 50.0);
    assert_eq!(clamp_trim(-80.0), -50.0);
    assert_eq!(clamp_trim(12.4), 12.0);
    assert_eq!(clamp_trim(2.5), 3.0);
    assert_eq!(clamp_trim(-2.5), -2.0); // JS Math.round(-2.5) === -2
    assert_eq!(effective_output_offset_ms(100.0, 12.4), 112.0);
}

#[test]
fn estimates_median_loopback_latency_from_confident_samples() {
    let ms = estimate_output_latency_ms(&[
        LatencySample {
            emit_host_ms: 0.0,
            detect_host_ms: 120.0,
            confidence: 0.9,
        },
        LatencySample {
            emit_host_ms: 0.0,
            detect_host_ms: 125.0,
            confidence: 0.8,
        },
        LatencySample {
            emit_host_ms: 0.0,
            detect_host_ms: 400.0,
            confidence: 0.1,
        },
        LatencySample {
            emit_host_ms: 0.0,
            detect_host_ms: 5000.0,
            confidence: 0.9,
        }, // >1s
    ]);
    assert_eq!(ms, 122.5);
    assert_eq!(estimate_output_latency_ms(&[]), 0.0);
}

#[test]
fn skew_warning_flags_outliers_vs_room_median() {
    let mk = |id: &str, lat: f64| NodeLatencyState {
        node_id: id.into(),
        measured_output_latency_ms: lat,
        delay_trim_ms: 99.0,
        calibrated_at_host_ms: 0.0,
        session_id: "s".into(),
        skew_warning: false,
    };
    let out = apply_skew_warnings(&[mk("a", 100.0), mk("b", 110.0), mk("c", 220.0)]);
    assert!(!out[0].skew_warning && !out[1].skew_warning && out[2].skew_warning);
    assert_eq!(out[0].delay_trim_ms, 50.0);
    assert!(apply_skew_warnings(&[]).is_empty());
}

#[test]
fn toa_latency_compensation_subtracts_emitter_latency() {
    assert_eq!(compensate_toa_for_latency(1000.0, 120.0), 880.0);
}
