use super::distance_matrix::DistanceEdge;
use super::types::Vec2;
use std::collections::HashSet;

/// Huber robust loss weight for residual r and scale δ.
pub fn huber_weight(r: f64, delta: f64) -> f64 {
    let a = r.abs();
    if a <= delta {
        1.0
    } else {
        delta / a
    }
}

#[derive(Debug, Clone, Default)]
pub struct RefineOptions {
    pub max_iterations: Option<usize>,
    pub huber_delta_m: Option<f64>,
    pub tol: Option<f64>,
    /// Indices that must not move (manual overrides).
    pub locked: HashSet<usize>,
}

#[derive(Clone, Copy, PartialEq)]
enum Axis {
    X,
    Y,
}

/// Damped Gauss–Newton / LM refinement of 2D positions with Huber weights.
/// Without locks, node 0 is pinned at the origin and node 1 on +X (gauge).
/// Returns (positions, median residual in meters).
pub fn refine_layout(
    positions: &[Vec2],
    edges: &[DistanceEdge],
    opts: &RefineOptions,
) -> (Vec<Vec2>, f64) {
    let max_iterations = opts.max_iterations.unwrap_or(40);
    let delta = opts.huber_delta_m.unwrap_or(0.35);
    let tol = opts.tol.unwrap_or(1e-6);
    let n = positions.len();
    if n == 0 || edges.is_empty() {
        return (positions.to_vec(), 0.0);
    }

    let mut pts = positions.to_vec();
    let use_gauge = opts.locked.is_empty();
    if use_gauge {
        pts[0] = Vec2::new(0.0, 0.0);
    }

    let mut prev_cost = f64::INFINITY;
    for iter in 0..max_iterations {
        let mut free: Vec<(usize, Axis)> = Vec::new();
        for i in 0..n {
            if opts.locked.contains(&i) || (use_gauge && i == 0) {
                continue;
            }
            free.push((i, Axis::X));
            if !(use_gauge && i == 1) {
                free.push((i, Axis::Y));
            }
        }
        let m = free.len();
        let mut jtj = vec![vec![0.0; m]; m];
        let mut jtr = vec![0.0; m];
        let mut residuals = Vec::with_capacity(edges.len());

        for e in edges {
            let (pi, pj) = (pts[e.i], pts[e.j]);
            let dx = pj.x - pi.x;
            let dy = pj.y - pi.y;
            let h = dx.hypot(dy);
            let dist = if h == 0.0 { 1e-9 } else { h };
            let r = dist - e.distance_m;
            residuals.push(r.abs());
            let w = e.weight * huber_weight(r, delta);
            let (dxi, dyi, dxj, dyj) = (-dx / dist, -dy / dist, dx / dist, dy / dist);
            let contrib = |node: usize, axis: Axis| -> f64 {
                if node == e.i {
                    if axis == Axis::X {
                        dxi
                    } else {
                        dyi
                    }
                } else if node == e.j {
                    if axis == Axis::X {
                        dxj
                    } else {
                        dyj
                    }
                } else {
                    0.0
                }
            };
            for a in 0..m {
                let ja = contrib(free[a].0, free[a].1);
                if ja == 0.0 {
                    continue;
                }
                jtr[a] += w * ja * r;
                for b in a..m {
                    let jb = contrib(free[b].0, free[b].1);
                    if jb == 0.0 {
                        continue;
                    }
                    let v = w * ja * jb;
                    jtj[a][b] += v;
                    if a != b {
                        jtj[b][a] += v;
                    }
                }
            }
        }

        let lambda = 1e-3 * (1.0 + iter as f64 * 0.05);
        for (i, row) in jtj.iter_mut().enumerate() {
            row[i] += lambda;
        }
        let neg: Vec<f64> = jtr.iter().map(|v| -v).collect();
        let step = solve_symmetric(jtj, neg);
        for (a, (i, axis)) in free.iter().enumerate() {
            match axis {
                Axis::X => pts[*i].x += step[a],
                Axis::Y => pts[*i].y += step[a],
            }
        }

        if use_gauge {
            let origin = pts[0];
            for p in pts.iter_mut() {
                p.x -= origin.x;
                p.y -= origin.y;
            }
            pts[0] = Vec2::new(0.0, 0.0);
            if n >= 2 {
                let p1 = pts[1];
                let ang = p1.y.atan2(p1.x);
                let (c, s) = ((-ang).cos(), (-ang).sin());
                for p in pts.iter_mut() {
                    let x = p.x * c - p.y * s;
                    let y = p.x * s + p.y * c;
                    p.x = x;
                    p.y = y;
                }
                if pts[1].x < 0.0 {
                    for p in pts.iter_mut() {
                        p.x = -p.x;
                    }
                }
            }
        }

        let cost: f64 = residuals.iter().map(|r| r * r).sum();
        if (prev_cost - cost).abs() / (prev_cost + 1e-9) < tol {
            break;
        }
        prev_cost = cost;
    }

    let mut finals: Vec<f64> = edges
        .iter()
        .map(|e| {
            let (pi, pj) = (pts[e.i], pts[e.j]);
            ((pj.x - pi.x).hypot(pj.y - pi.y) - e.distance_m).abs()
        })
        .collect();
    finals.sort_by(|a, b| a.partial_cmp(b).unwrap());
    let mid = finals.len() / 2;
    let median = if finals.is_empty() {
        0.0
    } else if finals.len().is_multiple_of(2) {
        (finals[mid - 1] + finals[mid]) / 2.0
    } else {
        finals[mid]
    };
    (pts, median)
}

/// Dense symmetric positive-definite solve via Gauss–Jordan with pivoting.
fn solve_symmetric(a: Vec<Vec<f64>>, b: Vec<f64>) -> Vec<f64> {
    let n = b.len();
    let mut m: Vec<Vec<f64>> = a
        .into_iter()
        .zip(b)
        .map(|(mut row, rhs)| {
            row.push(rhs);
            row
        })
        .collect();
    for col in 0..n {
        let mut pivot = col;
        for r in (col + 1)..n {
            if m[r][col].abs() > m[pivot][col].abs() {
                pivot = r;
            }
        }
        if m[pivot][col].abs() < 1e-12 {
            continue;
        }
        m.swap(col, pivot);
        let div = m[col][col];
        for c in col..=n {
            m[col][c] /= div;
        }
        for r in 0..n {
            if r == col {
                continue;
            }
            let f = m[r][col];
            for c in col..=n {
                let sub = f * m[col][c];
                m[r][c] -= sub;
            }
        }
    }
    m.iter().map(|row| row[n]).collect()
}
