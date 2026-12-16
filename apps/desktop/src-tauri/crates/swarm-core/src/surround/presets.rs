use crate::solver::Vec2;
use crate::spatial::{DevicePose, SpeakerType};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SurroundIntensity {
    Subtle,
    Balanced,
    Dramatic,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SurroundSpeed {
    Slow,
    Medium,
    Dynamic,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SurroundPresetId {
    Noop,
    GentleDrift,
    RoomOrbit,
    ZoneSplit,
    EnergyReactive,
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct IntensityParams {
    pub depth: f64,
    pub floor: f64,
}

/// Intensity → modulation depth and minimum gain floor.
pub fn intensity_params(i: SurroundIntensity) -> IntensityParams {
    match i {
        SurroundIntensity::Subtle => IntensityParams {
            depth: 0.25,
            floor: 0.3,
        },
        SurroundIntensity::Balanced => IntensityParams {
            depth: 0.5,
            floor: 0.25,
        },
        SurroundIntensity::Dramatic => IntensityParams {
            depth: 0.85,
            floor: 0.2,
        },
    }
}

/// Speed → orbit/drift period in seconds.
pub fn speed_period_sec(s: SurroundSpeed) -> f64 {
    match s {
        SurroundSpeed::Slow => 24.0,
        SurroundSpeed::Medium => 12.0,
        SurroundSpeed::Dynamic => 6.0,
    }
}

/// What the music is doing, as reported by the host (Energy-Reactive only).
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct EnergyState {
    pub level: f64,
    pub beat_count: u64,
}

#[derive(Debug, Clone)]
pub struct SurroundPresetContext<'a> {
    pub host_time_ms: f64,
    pub epoch_host_ms: f64,
    pub devices: &'a [DevicePose],
    pub intensity: SurroundIntensity,
    pub speed: SurroundSpeed,
    pub enable_mix: f64,
    pub energy: Option<EnergyState>,
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct SurroundPresetSample {
    pub position: Vec2,
    pub velocity: Vec2,
}

/// Presets are pure functions of shared time so all nodes stay coherent.
pub fn sample_preset(id: SurroundPresetId, ctx: &SurroundPresetContext) -> SurroundPresetSample {
    match id {
        SurroundPresetId::Noop => SurroundPresetSample {
            position: centroid(ctx.devices),
            velocity: Vec2::new(0.0, 0.0),
        },
        SurroundPresetId::GentleDrift => gentle_drift(ctx),
        SurroundPresetId::RoomOrbit => room_orbit(ctx),
        // Zone Split moves its mids and highs exactly like Gentle Drift.
        SurroundPresetId::ZoneSplit => gentle_drift(ctx),
        SurroundPresetId::EnergyReactive => energy_reactive(ctx),
    }
}

/// Who should carry the bass for a zone preset (`None` for presets without zones): the active
/// speakers that can reproduce bass. Phones and tablets cannot.
pub fn bass_node_ids(id: SurroundPresetId, ctx: &SurroundPresetContext) -> Option<Vec<String>> {
    match id {
        SurroundPresetId::ZoneSplit => Some(
            ctx.devices
                .iter()
                .filter(|d| {
                    d.active
                        && matches!(
                            d.speaker_type,
                            Some(SpeakerType::Laptop | SpeakerType::BluetoothSpeaker)
                        )
                })
                .map(|d| d.node_id.clone())
                .collect(),
        ),
        _ => None,
    }
}

/// Energy-Reactive: the emphasis follows the music. Quiet parts rest in the middle of the room;
/// louder music reaches toward the speakers with a little drift, and each beat hands the emphasis
/// to the next speaker. Same maths as `energyReactivePreset` in `@swarm/core`.
fn energy_reactive(ctx: &SurroundPresetContext) -> SurroundPresetSample {
    let level = ctx.energy.map_or(0.0, |e| e.level).clamp(0.0, 1.0);
    let depth = intensity_params(ctx.intensity).depth;
    let c = centroid(ctx.devices);
    let drift = gentle_drift(ctx);
    let active: Vec<&DevicePose> = ctx.devices.iter().filter(|d| d.active).collect();
    let (mut x, mut y) = (c.x, c.y);
    if !active.is_empty() {
        let beat = ctx.energy.map_or(0, |e| e.beat_count) as usize;
        let target = active[beat % active.len()].position;
        let reach = level * (0.4 + 0.6 * depth);
        x += (target.x - c.x) * reach;
        y += (target.y - c.y) * reach;
    }
    // A little drift keeps it alive between beats; it fades with the level.
    let k = level * 0.3;
    SurroundPresetSample {
        position: Vec2::new(
            x + (drift.position.x - c.x) * k,
            y + (drift.position.y - c.y) * k,
        ),
        velocity: Vec2::new(drift.velocity.x * k, drift.velocity.y * k),
    }
}

/// Gentle Drift / AirPod Flow: slow organic L↔R and front↔back emphasis.
fn gentle_drift(ctx: &SurroundPresetContext) -> SurroundPresetSample {
    let depth = intensity_params(ctx.intensity).depth;
    let period = speed_period_sec(ctx.speed);
    let t = (ctx.host_time_ms - ctx.epoch_host_ms) / 1000.0;
    let c = centroid(ctx.devices);
    let span = room_span(ctx.devices);
    let wx = (std::f64::consts::PI * 2.0) / period;
    let wy = (std::f64::consts::PI * 2.0) / (period * 1.37);
    SurroundPresetSample {
        position: Vec2::new(
            c.x + (wx * t).sin() * span.x * 0.35 * depth,
            c.y + (wy * t + 0.7).sin() * span.y * 0.35 * depth,
        ),
        velocity: Vec2::new(
            (wx * t).cos() * wx * span.x * 0.35 * depth,
            (wy * t + 0.7).cos() * wy * span.y * 0.35 * depth,
        ),
    }
}

/// Room Orbit: virtual source circles the convex hull perimeter.
fn room_orbit(ctx: &SurroundPresetContext) -> SurroundPresetSample {
    let depth = intensity_params(ctx.intensity).depth;
    let period = speed_period_sec(ctx.speed);
    let t = (ctx.host_time_ms - ctx.epoch_host_ms) / 1000.0;
    let positions: Vec<Vec2> = ctx.devices.iter().map(|d| d.position).collect();
    let hull = convex_hull(&positions);
    if hull.is_empty() {
        return SurroundPresetSample {
            position: Vec2::new(0.0, 0.0),
            velocity: Vec2::new(0.0, 0.0),
        };
    }
    let peri = perimeter_length(&hull);
    // JS: ((t / period) % 1 + 1) % 1 — `%` keeps the dividend's sign, same as Rust.
    let u = (((t / period) % 1.0) + 1.0) % 1.0;
    let (point, tangent) = point_along_polygon(&hull, u * peri);
    let c = centroid(ctx.devices);
    let mix = 0.35 + 0.65 * depth;
    let speed = peri / period;
    SurroundPresetSample {
        position: Vec2::new(c.x + (point.x - c.x) * mix, c.y + (point.y - c.y) * mix),
        velocity: Vec2::new(tangent.x * speed * mix, tangent.y * speed * mix),
    }
}

pub fn centroid(devices: &[DevicePose]) -> Vec2 {
    let active: Vec<&DevicePose> = devices.iter().filter(|d| d.active).collect();
    if active.is_empty() {
        return Vec2::new(0.0, 0.0);
    }
    let (sx, sy) = active
        .iter()
        .fold((0.0, 0.0), |a, d| (a.0 + d.position.x, a.1 + d.position.y));
    Vec2::new(sx / active.len() as f64, sy / active.len() as f64)
}

fn room_span(devices: &[DevicePose]) -> Vec2 {
    let active: Vec<&DevicePose> = devices.iter().filter(|d| d.active).collect();
    if active.is_empty() {
        return Vec2::new(1.0, 1.0);
    }
    let (mut min_x, mut max_x, mut min_y, mut max_y) = (
        f64::INFINITY,
        f64::NEG_INFINITY,
        f64::INFINITY,
        f64::NEG_INFINITY,
    );
    for d in active {
        min_x = min_x.min(d.position.x);
        max_x = max_x.max(d.position.x);
        min_y = min_y.min(d.position.y);
        max_y = max_y.max(d.position.y);
    }
    Vec2::new((max_x - min_x).max(1.0), (max_y - min_y).max(1.0))
}

/// Andrew's monotone chain convex hull.
pub fn convex_hull(points: &[Vec2]) -> Vec<Vec2> {
    let mut pts = points.to_vec();
    pts.sort_by(|a, b| {
        if a.x == b.x {
            a.y.partial_cmp(&b.y).unwrap_or(std::cmp::Ordering::Equal)
        } else {
            a.x.partial_cmp(&b.x).unwrap_or(std::cmp::Ordering::Equal)
        }
    });
    if pts.len() <= 1 {
        return pts;
    }
    let cross = |o: Vec2, a: Vec2, b: Vec2| (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);
    let mut lower: Vec<Vec2> = Vec::new();
    for &p in &pts {
        while lower.len() >= 2 && cross(lower[lower.len() - 2], lower[lower.len() - 1], p) <= 0.0 {
            lower.pop();
        }
        lower.push(p);
    }
    let mut upper: Vec<Vec2> = Vec::new();
    for &p in pts.iter().rev() {
        while upper.len() >= 2 && cross(upper[upper.len() - 2], upper[upper.len() - 1], p) <= 0.0 {
            upper.pop();
        }
        upper.push(p);
    }
    lower.pop();
    upper.pop();
    lower.extend(upper);
    lower
}

fn perimeter_length(poly: &[Vec2]) -> f64 {
    let mut s = 0.0;
    for i in 0..poly.len() {
        let (a, b) = (poly[i], poly[(i + 1) % poly.len()]);
        s += (b.x - a.x).hypot(b.y - a.y);
    }
    if s == 0.0 {
        1.0
    } else {
        s
    }
}

fn point_along_polygon(poly: &[Vec2], along: f64) -> (Vec2, Vec2) {
    let peri = perimeter_length(poly);
    let mut rem = ((along % peri) + peri) % peri;
    for i in 0..poly.len() {
        let (a, b) = (poly[i], poly[(i + 1) % poly.len()]);
        let h = (b.x - a.x).hypot(b.y - a.y);
        let len = if h == 0.0 { 1e-9 } else { h };
        if rem <= len {
            let t = rem / len;
            return (
                Vec2::new(a.x + (b.x - a.x) * t, a.y + (b.y - a.y) * t),
                Vec2::new((b.x - a.x) / len, (b.y - a.y) / len),
            );
        }
        rem -= len;
    }
    (poly[0], Vec2::new(1.0, 0.0))
}
