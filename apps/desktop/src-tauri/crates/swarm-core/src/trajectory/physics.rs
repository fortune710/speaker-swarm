use crate::solver::Vec2;

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct TrajectoryState {
    pub position: Vec2,
    pub velocity: Vec2,
    /// 0–1 remaining energy / amplitude envelope.
    pub energy: f64,
    pub alive: bool,
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Bounds {
    pub min_x: f64,
    pub min_y: f64,
    pub max_x: f64,
    pub max_y: f64,
}

#[derive(Debug, Clone, Copy)]
pub struct TrajectoryOptions {
    pub friction: f64,
    pub energy_decay: f64,
    pub stop_speed: f64,
    pub bounds: Option<Bounds>,
    pub restitution: f64,
}

impl Default for TrajectoryOptions {
    fn default() -> Self {
        Self {
            friction: 0.35,
            energy_decay: 0.15,
            stop_speed: 0.05,
            bounds: None,
            restitution: 0.85,
        }
    }
}

#[derive(Debug, Clone, Copy)]
pub struct ThrowIntent {
    pub origin: Vec2,
    pub velocity: Vec2,
    pub target: Option<Vec2>,
}

/// Pure 2D trajectory step. Deterministic given state + dt.
pub fn step_trajectory(
    state: &TrajectoryState,
    dt_sec: f64,
    o: &TrajectoryOptions,
) -> TrajectoryState {
    if !state.alive {
        return *state;
    }
    let damp = (-o.friction * dt_sec).exp();
    let mut vx = state.velocity.x * damp;
    let mut vy = state.velocity.y * damp;
    let mut x = state.position.x + vx * dt_sec;
    let mut y = state.position.y + vy * dt_sec;

    if let Some(b) = o.bounds {
        if x < b.min_x {
            x = b.min_x + (b.min_x - x);
            vx = vx.abs() * o.restitution;
        } else if x > b.max_x {
            x = b.max_x - (x - b.max_x);
            vx = -vx.abs() * o.restitution;
        }
        if y < b.min_y {
            y = b.min_y + (b.min_y - y);
            vy = vy.abs() * o.restitution;
        } else if y > b.max_y {
            y = b.max_y - (y - b.max_y);
            vy = -vy.abs() * o.restitution;
        }
    }

    let energy = state.energy * (-o.energy_decay * dt_sec).exp();
    let speed = vx.hypot(vy);
    let alive = energy > 0.02 && speed >= o.stop_speed;
    TrajectoryState {
        position: Vec2::new(x, y),
        velocity: Vec2::new(vx, vy),
        energy: if alive { energy } else { 0.0 },
        alive,
    }
}

/// Build the initial trajectory from a swipe/flick gesture.
pub fn launch_throw(intent: &ThrowIntent, energy: f64) -> TrajectoryState {
    let mut velocity = intent.velocity;
    if let Some(t) = intent.target {
        let dx = t.x - intent.origin.x;
        let dy = t.y - intent.origin.y;
        let h = dx.hypot(dy);
        let len = if h == 0.0 { 1.0 } else { h };
        let speed = velocity.x.hypot(velocity.y);
        velocity = Vec2::new(dx / len * speed, dy / len * speed);
    }
    TrajectoryState {
        position: intent.origin,
        velocity,
        energy,
        alive: true,
    }
}

/// Map a screen swipe (pixels, ms) to world velocity using map scale (m/px).
pub fn swipe_to_velocity(dx_px: f64, dy_px: f64, dt_ms: f64, m_per_px: f64, gain: f64) -> Vec2 {
    let dt = dt_ms.max(16.0) / 1000.0;
    Vec2::new(dx_px * m_per_px / dt * gain, dy_px * m_per_px / dt * gain)
}

/// Pick the nearest device inside a forward cone along `direction`.
pub fn flick_target_device(
    origin: Vec2,
    direction: Vec2,
    devices: &[(String, Vec2)],
    max_angle_deg: f64,
) -> Option<String> {
    let h = direction.x.hypot(direction.y);
    let dir_len = if h == 0.0 { 1.0 } else { h };
    let (ux, uy) = (direction.x / dir_len, direction.y / dir_len);
    let mut best: Option<(&str, f64)> = None;
    for (id, pos) in devices {
        let dx = pos.x - origin.x;
        let dy = pos.y - origin.y;
        let d = dx.hypot(dy);
        let dist = if d == 0.0 { 1e-9 } else { d };
        let cos = (dx * ux + dy * uy) / dist;
        let angle = cos.clamp(-1.0, 1.0).acos() * 180.0 / std::f64::consts::PI;
        if angle > max_angle_deg {
            continue;
        }
        let score = dist / cos.max(0.15);
        if best.is_none_or(|(_, s)| score < s) {
            best = Some((id, score));
        }
    }
    best.map(|(id, _)| id.to_owned())
}
