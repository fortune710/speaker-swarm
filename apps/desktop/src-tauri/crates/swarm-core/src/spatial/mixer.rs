use super::types::*;

/// Pure deterministic spatial renderer with equal-power (constant-power)
/// gains: Σ g² ≈ 1 (±1%) after floor redistribution.
pub fn render_spatial_mix(
    sound: &SoundObject,
    devices: &[DevicePose],
    opts: &SpatialMixOptions,
) -> Vec<NodeMix> {
    let active: Vec<&DevicePose> = devices.iter().filter(|d| d.active).collect();
    if active.is_empty() {
        return Vec::new();
    }

    struct Raw<'a> {
        node_id: &'a str,
        weight: f64,
        delay_ms: f64,
        playback_rate: f64,
        dx: f64,
        dy: f64,
    }
    let raw: Vec<Raw> = active
        .iter()
        .map(|d| {
            let dx = d.position.x - sound.position.x;
            let dy = d.position.y - sound.position.y;
            let dist = dx.hypot(dy);
            let atten = distance_attenuation(dist, opts.ref_distance_m, opts.rolloff);
            let proximity = 1.0 / (1.0 + dist);
            let delay_ms = ((dist / opts.speed_of_sound_ms) * 1000.0).min(opts.max_delay_ms);
            let mut playback_rate = 1.0;
            if let (true, Some(v)) = (opts.doppler, sound.velocity) {
                let inv = if dist > 1e-6 { 1.0 / dist } else { 0.0 };
                let vr = (v.x * dx + v.y * dy) * inv;
                playback_rate =
                    (opts.speed_of_sound_ms / (opts.speed_of_sound_ms + vr)).clamp(0.5, 2.0);
            }
            Raw {
                node_id: &d.node_id,
                weight: atten * proximity,
                delay_ms,
                playback_rate,
                dx,
                dy,
            }
        })
        .collect();

    let gains = apply_floor_equal_power(
        &raw.iter().map(|r| r.weight).collect::<Vec<_>>(),
        opts.floor,
    );
    raw.iter()
        .zip(gains)
        .map(|(r, gain)| NodeMix {
            node_id: r.node_id.to_owned(),
            gain,
            pan: (r.dx / (r.dx.abs() + r.dy.abs() + 1e-6)).clamp(-1.0, 1.0),
            delay_ms: r.delay_ms,
            playback_rate: r.playback_rate,
            low_gain: None,
            high_gain: None,
        })
        .collect()
}

pub fn distance_attenuation(distance_m: f64, ref_distance_m: f64, rolloff: f64) -> f64 {
    let d = distance_m.max(ref_distance_m * 0.1);
    (ref_distance_m / d).powf(rolloff)
}

/// Raise gains below `floor`, preserving equal-power when possible. For large
/// N where N·floor² > 1 the effective floor is capped at 1/√N.
pub fn apply_floor_equal_power(gains: &[f64], floor: f64) -> Vec<f64> {
    if gains.is_empty() {
        return Vec::new();
    }
    let n = gains.len() as f64;
    let max_floor = 1.0 / n.sqrt();
    let effective_floor = floor.min(max_floor * 0.999);
    let e0 = gains.iter().map(|g| g * g).sum::<f64>();
    let e0 = if e0 == 0.0 { 1.0 } else { e0 };
    let out: Vec<f64> = gains
        .iter()
        .map(|g| (g / e0.sqrt()).max(effective_floor))
        .collect();
    let energy = out.iter().map(|g| g * g).sum::<f64>();
    let energy = if energy == 0.0 { 1.0 } else { energy };
    if energy <= 1.0 {
        let scale = (1.0 / energy).sqrt();
        return out.iter().map(|g| g * scale).collect();
    }
    let mut guarded = out;
    for _ in 0..8 {
        let e = guarded.iter().map(|g| g * g).sum::<f64>();
        if (e - 1.0).abs() < 0.01 {
            break;
        }
        let scale = (1.0 / e).sqrt();
        guarded = guarded
            .iter()
            .map(|g| (g * scale).max(effective_floor))
            .collect();
    }
    guarded
}

/// Σ g² should be ~1 (±1%).
pub fn sum_squares(gains: &[f64]) -> f64 {
    gains.iter().map(|g| g * g).sum()
}
