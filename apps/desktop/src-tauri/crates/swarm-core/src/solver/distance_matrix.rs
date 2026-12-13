use super::speed_of_sound::delay_ms_to_meters;
use super::types::PairMeasurement;
use std::collections::HashMap;

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct DistanceEdge {
    pub i: usize,
    pub j: usize,
    pub distance_m: f64,
    pub weight: f64,
}

pub struct DistanceMatrix {
    pub distances: Vec<Vec<f64>>,
    pub weights: Vec<Vec<f64>>,
    pub edges: Vec<DistanceEdge>,
}

/// Weighted undirected distance matrix from pairwise ToA/TDoA delays.
/// Missing pairs stay NaN; redundant measurements are confidence-averaged.
pub fn build_distance_matrix(
    node_ids: &[String],
    measurements: &[PairMeasurement],
    temperature_c: f64,
) -> DistanceMatrix {
    let n = node_ids.len();
    let index: HashMap<&str, usize> = node_ids
        .iter()
        .enumerate()
        .map(|(i, id)| (id.as_str(), i))
        .collect();
    let mut distances = vec![vec![f64::NAN; n]; n];
    let mut weights = vec![vec![0.0; n]; n];
    for i in 0..n {
        distances[i][i] = 0.0;
        weights[i][i] = 1.0;
    }

    // Insertion-ordered accumulation (JS Map semantics) for deterministic edges.
    let mut order: Vec<(usize, usize)> = Vec::new();
    let mut acc: HashMap<(usize, usize), (f64, f64)> = HashMap::new();
    for m in measurements {
        let (Some(&i), Some(&j)) = (index.get(m.from_id.as_str()), index.get(m.to_id.as_str()))
        else {
            continue;
        };
        if i == j {
            continue;
        }
        let dist = m
            .distance_m
            .unwrap_or_else(|| delay_ms_to_meters(m.delay_ms, temperature_c));
        if !dist.is_finite() || dist < 0.0 {
            continue;
        }
        let w = m.confidence.clamp(0.0, 1.0);
        if w <= 0.0 {
            continue;
        }
        let key = (i.min(j), i.max(j));
        let entry = acc.entry(key).or_insert_with(|| {
            order.push(key);
            (0.0, 0.0)
        });
        entry.0 += dist * w;
        entry.1 += w;
    }

    let mut edges = Vec::new();
    for key in order {
        let (sum, w_sum) = acc[&key];
        if w_sum <= 0.0 {
            continue;
        }
        let (a, b) = key;
        let d = sum / w_sum;
        distances[a][b] = d;
        distances[b][a] = d;
        weights[a][b] = w_sum;
        weights[b][a] = w_sum;
        edges.push(DistanceEdge {
            i: a,
            j: b,
            distance_m: d,
            weight: w_sum,
        });
    }
    DistanceMatrix {
        distances,
        weights,
        edges,
    }
}
