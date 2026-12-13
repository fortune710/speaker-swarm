use super::types::Vec2;

/// Classic MDS from a (possibly incomplete) distance matrix. Missing = NaN.
/// Missing entries are filled by Floyd–Warshall; top eigenvectors come from
/// deflated power iteration with the same deterministic seeding as the TS core.
pub fn classical_mds(distances: &[Vec<f64>], dim: usize) -> Vec<Vec2> {
    let n = distances.len();
    if n == 0 {
        return Vec::new();
    }
    if n == 1 {
        return vec![Vec2::new(0.0, 0.0)];
    }

    let mut d: Vec<Vec<f64>> = distances
        .iter()
        .map(|row| {
            row.iter()
                .map(|v| if v.is_finite() { *v } else { f64::INFINITY })
                .collect()
        })
        .collect();
    for k in 0..n {
        for i in 0..n {
            for j in 0..n {
                let via = d[i][k] + d[k][j];
                if via < d[i][j] {
                    d[i][j] = via;
                }
            }
        }
    }
    for row in d.iter_mut() {
        for v in row.iter_mut() {
            if !v.is_finite() {
                *v = 1.0;
            }
        }
    }

    // Double centering of squared distances.
    let mut row_mean = vec![0.0; n];
    let mut grand = 0.0;
    for i in 0..n {
        for j in 0..n {
            let s = d[i][j] * d[i][j];
            row_mean[i] += s;
            grand += s;
        }
    }
    for r in row_mean.iter_mut() {
        *r /= n as f64;
    }
    grand /= (n * n) as f64;
    let mut b = vec![vec![0.0; n]; n];
    for i in 0..n {
        for j in 0..n {
            let s = d[i][j] * d[i][j];
            b[i][j] = -0.5 * (s - row_mean[i] - row_mean[j] + grand);
        }
    }

    let mut eigs: Vec<(f64, Vec<f64>)> = Vec::new();
    for e in 0..dim {
        let mut v: Vec<f64> = (0..n)
            .map(|i| (((i + 1) as f64) * (e as f64 + 1.7)).sin())
            .collect();
        normalize(&mut v);
        let mut value = 0.0;
        for _ in 0..64 {
            let mut av = mul(&b, &v);
            for (_, prev) in &eigs {
                let proj = dot(&av, prev);
                for i in 0..n {
                    av[i] -= proj * prev[i];
                }
            }
            value = dot(&v, &av);
            normalize(&mut av);
            v = av;
        }
        eigs.push((value, v));
    }

    (0..n)
        .map(|i| Vec2 {
            x: eigs.first().map_or(0.0, |e| e.0.max(0.0).sqrt() * e.1[i]),
            y: if dim > 1 {
                eigs.get(1).map_or(0.0, |e| e.0.max(0.0).sqrt() * e.1[i])
            } else {
                0.0
            },
        })
        .collect()
}

fn mul(a: &[Vec<f64>], v: &[f64]) -> Vec<f64> {
    a.iter()
        .map(|row| row.iter().zip(v).map(|(x, y)| x * y).sum())
        .collect()
}

fn dot(a: &[f64], b: &[f64]) -> f64 {
    a.iter().zip(b).map(|(x, y)| x * y).sum()
}

fn normalize(v: &mut [f64]) {
    let n = dot(v, v).sqrt();
    let n = if n == 0.0 { 1.0 } else { n };
    for x in v.iter_mut() {
        *x /= n;
    }
}
