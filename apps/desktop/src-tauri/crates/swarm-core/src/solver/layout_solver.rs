use super::distance_matrix::{build_distance_matrix, DistanceEdge};
use super::mds::classical_mds;
use super::refine::{refine_layout, RefineOptions};
use super::types::*;
use std::collections::{HashMap, HashSet};
use std::time::Instant;

pub struct SolverInput {
    pub node_ids: Vec<String>,
    pub measurements: Vec<PairMeasurement>,
    /// Existing manual overrides — preserved and not overwritten.
    pub manual_overrides: HashMap<String, Vec2>,
    pub options: SolveOptions,
}

fn finish(
    nodes: Vec<LayoutNode>,
    median_residual_m: f64,
    t0: Instant,
    mode: SolveMode,
    note: Option<&str>,
) -> SolveResult {
    SolveResult {
        nodes,
        median_residual_m,
        solve_time_ms: t0.elapsed().as_secs_f64() * 1000.0,
        mode,
        ambiguity_note: note.map(str::to_owned),
    }
}

/// Relative 2D room layout from pairwise ToA/TDoA measurements. Node 0 is the
/// origin, node 1 lies on +X; mirror ambiguity remains. Fallbacks: 0 → empty,
/// 1 → origin point, 2 → 1D line.
pub fn solve_layout(input: &SolverInput) -> SolveResult {
    let t0 = Instant::now();
    let temperature_c = input.options.temperature_c.unwrap_or(20.0);
    let ids = &input.node_ids;
    let manuals = &input.manual_overrides;

    match ids.len() {
        0 => return finish(vec![], 0.0, t0, SolveMode::Empty, None),
        1 => {
            let id = &ids[0];
            let pos = manuals.get(id).copied().unwrap_or(Vec2::new(0.0, 0.0));
            return finish(
                vec![LayoutNode {
                    node_id: id.clone(),
                    position: pos,
                    uncertainty_m: 0.0,
                    calibrated: false,
                    manual_override: manuals.contains_key(id),
                }],
                0.0,
                t0,
                SolveMode::Point,
                Some("Single device placed at origin (or manual override)."),
            );
        }
        2 => {
            let (a, b) = (&ids[0], &ids[1]);
            let dm = build_distance_matrix(ids, &input.measurements, temperature_c);
            let d = dm.edges.first().map_or(1.0, |e| e.distance_m);
            let pos_a = manuals.get(a).copied().unwrap_or(Vec2::new(0.0, 0.0));
            let pos_b = manuals.get(b).copied().unwrap_or_else(|| {
                if manuals.contains_key(a) {
                    Vec2::new(pos_a.x + d, pos_a.y)
                } else {
                    Vec2::new(d, 0.0)
                }
            });
            let calibrated = !dm.edges.is_empty();
            let residual = if dm.edges.is_empty() {
                0.0
            } else {
                ((pos_b.x - pos_a.x).hypot(pos_b.y - pos_a.y) - d).abs()
            };
            return finish(
                vec![
                    LayoutNode {
                        node_id: a.clone(),
                        position: pos_a,
                        uncertainty_m: 0.15,
                        calibrated,
                        manual_override: manuals.contains_key(a),
                    },
                    LayoutNode {
                        node_id: b.clone(),
                        position: pos_b,
                        uncertainty_m: 0.25,
                        calibrated,
                        manual_override: manuals.contains_key(b),
                    },
                ],
                residual,
                t0,
                SolveMode::Line,
                Some("Two-device fallback: 1D line. Add a third device for 2D."),
            );
        }
        _ => {}
    }

    let dm = build_distance_matrix(ids, &input.measurements, temperature_c);
    let mut init = classical_mds(&dm.distances, 2);
    let mut locked = HashSet::new();
    for (i, id) in ids.iter().enumerate() {
        if let Some(p) = manuals.get(id) {
            init[i] = *p;
            locked.insert(i);
        }
    }
    let (positions, median_residual_m) = refine_layout(
        &init,
        &dm.edges,
        &RefineOptions {
            max_iterations: input.options.max_iterations,
            huber_delta_m: input.options.huber_delta_m,
            tol: input.options.tol,
            locked,
        },
    );

    let nodes = ids
        .iter()
        .enumerate()
        .map(|(i, id)| LayoutNode {
            node_id: id.clone(),
            position: positions[i],
            uncertainty_m: estimate_uncertainty(i, &dm.edges, &positions),
            calibrated: dm.edges.len() >= ids.len() - 1,
            manual_override: manuals.contains_key(id),
        })
        .collect();
    finish(
        nodes,
        median_residual_m,
        t0,
        SolveMode::Mds,
        Some("Relative layout; mirror/rotation ambiguity may be flipped in the UI."),
    )
}

fn estimate_uncertainty(i: usize, edges: &[DistanceEdge], positions: &[Vec2]) -> f64 {
    let related: Vec<&DistanceEdge> = edges.iter().filter(|e| e.i == i || e.j == i).collect();
    if related.is_empty() {
        return 2.0;
    }
    let mut acc = 0.0;
    for e in &related {
        let (pi, pj) = (positions[e.i], positions[e.j]);
        let r = ((pj.x - pi.x).hypot(pj.y - pi.y) - e.distance_m).abs();
        acc += r / e.weight.max(1e-3);
    }
    let w_sum = related.len() as f64;
    ((acc / w_sum) * 1.5 + 0.1 / w_sum.sqrt()).clamp(0.05, 3.0)
}

/// Apply flip/rotate controls for mirror ambiguity.
pub fn apply_layout_transform(nodes: &[LayoutNode], t: LayoutTransform) -> Vec<LayoutNode> {
    let (c, s) = (t.rotation_rad.cos(), t.rotation_rad.sin());
    nodes
        .iter()
        .map(|n| {
            let mut x = n.position.x * c - n.position.y * s;
            let mut y = n.position.x * s + n.position.y * c;
            if t.flip_x {
                x = -x;
            }
            if t.flip_y {
                y = -y;
            }
            LayoutNode {
                position: Vec2::new(x, y),
                ..n.clone()
            }
        })
        .collect()
}

/// Merge a solver result with locked manual overrides.
pub fn merge_manual_overrides(
    solved: Vec<LayoutNode>,
    manuals: &HashMap<String, Vec2>,
) -> Vec<LayoutNode> {
    solved
        .into_iter()
        .map(|n| match manuals.get(&n.node_id) {
            Some(p) => LayoutNode {
                position: *p,
                manual_override: true,
                ..n
            },
            None => n,
        })
        .collect()
}
