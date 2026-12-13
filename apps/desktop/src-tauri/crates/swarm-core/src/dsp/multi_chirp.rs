use crate::{mad, median};

#[derive(Debug, Clone, PartialEq)]
pub struct MultiChirpAggregate {
    pub median_toa_sec: f64,
    pub mad_spread_sec: f64,
    pub count: usize,
    pub values: Vec<f64>,
}

/// Median-of-N aggregation with MAD spread (×1.4826).
pub fn aggregate_toas(toa_sec_list: &[f64]) -> MultiChirpAggregate {
    let values: Vec<f64> = toa_sec_list
        .iter()
        .copied()
        .filter(|v| v.is_finite())
        .collect();
    let med = median(&values);
    MultiChirpAggregate {
        median_toa_sec: med,
        mad_spread_sec: mad(&values, med) * 1.4826,
        count: values.len(),
        values,
    }
}

pub fn variance(values: &[f64]) -> f64 {
    if values.len() < 2 {
        return 0.0;
    }
    let mean = values.iter().sum::<f64>() / values.len() as f64;
    values.iter().map(|v| (v - mean).powi(2)).sum::<f64>() / (values.len() - 1) as f64
}
