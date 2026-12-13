#[derive(Debug, Clone, Copy, PartialEq, Default)]
pub struct Vec2 {
    pub x: f64,
    pub y: f64,
}

impl Vec2 {
    pub const fn new(x: f64, y: f64) -> Self {
        Self { x, y }
    }
}

#[derive(Debug, Clone, PartialEq)]
pub struct LayoutNode {
    pub node_id: String,
    pub position: Vec2,
    /// 1σ positional uncertainty in meters (approximate).
    pub uncertainty_m: f64,
    /// True when position comes from a calibrated solve.
    pub calibrated: bool,
    /// Manual override locks this node against automatic solver updates.
    pub manual_override: bool,
}

#[derive(Debug, Clone, PartialEq)]
pub struct PairMeasurement {
    pub from_id: String,
    pub to_id: String,
    /// One-way acoustic delay in ms.
    pub delay_ms: f64,
    /// Optional explicit distance override (meters).
    pub distance_m: Option<f64>,
    /// 0–1 confidence; low values are down-weighted.
    pub confidence: f64,
}

#[derive(Debug, Clone, Copy, Default)]
pub struct SolveOptions {
    pub temperature_c: Option<f64>,
    pub max_iterations: Option<usize>,
    pub huber_delta_m: Option<f64>,
    pub tol: Option<f64>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SolveMode {
    Mds,
    Line,
    Point,
    Empty,
}

#[derive(Debug, Clone, PartialEq)]
pub struct SolveResult {
    pub nodes: Vec<LayoutNode>,
    pub median_residual_m: f64,
    pub solve_time_ms: f64,
    pub mode: SolveMode,
    pub ambiguity_note: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct LayoutTransform {
    /// Radians, counterclockwise.
    pub rotation_rad: f64,
    pub flip_x: bool,
    pub flip_y: bool,
}
