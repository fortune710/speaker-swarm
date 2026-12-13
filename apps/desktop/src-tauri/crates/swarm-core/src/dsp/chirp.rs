#[derive(Debug, Clone, Copy, PartialEq)]
pub enum ChirpKind {
    LogSweep,
    Golay,
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct ChirpSpec {
    pub kind: ChirpKind,
    pub f0: f64,
    pub f1: f64,
    pub duration_ms: f64,
    pub fade_ms: f64,
    pub amplitude: f64,
    pub golay_order: Option<u32>,
}

fn tukey_window(n: usize, fade_samples: usize) -> Vec<f32> {
    let fade = fade_samples.min(n / 2);
    let mut w = vec![0.0f32; n];
    for (i, slot) in w.iter_mut().enumerate() {
        *slot = if i < fade {
            (0.5 * (1.0 - (std::f64::consts::PI * i as f64 / fade as f64).cos())) as f32
        } else if i >= n - fade {
            (0.5 * (1.0 - (std::f64::consts::PI * (n - 1 - i) as f64 / fade as f64).cos())) as f32
        } else {
            1.0
        };
    }
    w
}

/// Deterministic log sine sweep (f0..f1), Tukey-faded.
pub fn render_log_sweep(spec: &ChirpSpec, sample_rate: f64) -> Vec<f32> {
    let n = ((spec.duration_ms / 1000.0) * sample_rate).round().max(1.0) as usize;
    let t1 = n as f64 / sample_rate;
    let k = (spec.f1 / spec.f0).ln();
    let fade_samples = ((spec.fade_ms / 1000.0) * sample_rate).round() as usize;
    let win = tukey_window(n, fade_samples);
    let mut out = vec![0.0f32; n];
    for (i, slot) in out.iter_mut().enumerate() {
        let t = i as f64 / sample_rate;
        let phase =
            ((2.0 * std::f64::consts::PI * spec.f0 * t1) / k) * (((t / t1) * k).exp() - 1.0);
        *slot = (phase.sin() * spec.amplitude * win[i] as f64) as f32;
    }
    out
}

fn golay_pair(order: u32) -> (Vec<f64>, Vec<f64>) {
    let mut a = vec![1.0];
    let mut b = vec![1.0];
    for _ in 0..order {
        let a_next: Vec<f64> = a.iter().chain(b.iter()).copied().collect();
        let b_next: Vec<f64> = a.iter().copied().chain(b.iter().map(|x| -x)).collect();
        a = a_next;
        b = b_next;
    }
    (a, b)
}

/// Golay complementary bipolar sequence expanded to samples.
pub fn render_golay(
    spec: &ChirpSpec,
    sample_rate: f64,
    samples_per_chip: usize,
) -> (Vec<f32>, Vec<f32>) {
    let order = spec.golay_order.unwrap_or(8);
    let (ga, gb) = golay_pair(order);
    let expand = |seq: &[f64]| -> Vec<f32> {
        let n = seq.len() * samples_per_chip;
        let fade_samples = ((spec.fade_ms / 1000.0) * sample_rate).round() as usize;
        let win = tukey_window(n, fade_samples.min(n / 4));
        let mut out = vec![0.0f32; n];
        for (i, chip) in seq.iter().enumerate() {
            for j in 0..samples_per_chip {
                let idx = i * samples_per_chip + j;
                out[idx] = (chip * spec.amplitude * win[idx] as f64) as f32;
            }
        }
        out
    };
    (expand(&ga), expand(&gb))
}

pub fn render_chirp(spec: &ChirpSpec, sample_rate: f64) -> Vec<f32> {
    match spec.kind {
        ChirpKind::Golay => {
            let (mut a, b) = render_golay(spec, sample_rate, 4);
            a.extend(b);
            a
        }
        ChirpKind::LogSweep => render_log_sweep(spec, sample_rate),
    }
}

/// Default Phase-1 chirp spec (~300 ms).
pub fn default_chirp_spec() -> ChirpSpec {
    ChirpSpec {
        kind: ChirpKind::LogSweep,
        f0: 2000.0,
        f1: 10000.0,
        duration_ms: 300.0,
        fade_ms: 5.0,
        amplitude: 0.8,
        golay_order: None,
    }
}
