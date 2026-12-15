use super::presets::*;
use crate::solver::Vec2;
use crate::spatial::{render_spatial_mix, DevicePose, NodeMix, SoundObject, SpatialMixOptions};

/// Minimum enable/disable ramp (ms).
pub const SURROUND_RAMP_MS: f64 = 500.0;

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct SurroundState {
    pub enabled: bool,
    pub preset_id: SurroundPresetId,
    pub intensity: SurroundIntensity,
    pub speed: SurroundSpeed,
    /// None until first enable — distinguishes unset from epoch 0.
    pub epoch_host_ms: Option<f64>,
    pub ramp_started_host_ms: f64,
    pub ramp_from: f64,
    pub ramp_target: f64,
}

#[derive(Debug, Clone)]
pub struct SurroundFrame {
    pub mixes: Vec<NodeMix>,
    pub sound_position: Vec2,
    pub enable_mix: f64,
    pub floor: f64,
}

#[derive(Debug, Clone)]
pub struct SurroundEngine {
    state: SurroundState,
}

impl Default for SurroundEngine {
    fn default() -> Self {
        Self {
            state: SurroundState {
                enabled: false,
                preset_id: SurroundPresetId::GentleDrift,
                intensity: SurroundIntensity::Subtle,
                speed: SurroundSpeed::Medium,
                epoch_host_ms: None,
                ramp_started_host_ms: 0.0,
                ramp_from: 0.0,
                ramp_target: 0.0,
            },
        }
    }
}

impl SurroundEngine {
    pub fn state(&self) -> SurroundState {
        self.state
    }
    pub fn set_preset(&mut self, id: SurroundPresetId) {
        self.state.preset_id = id;
    }
    pub fn set_intensity(&mut self, i: SurroundIntensity) {
        self.state.intensity = i;
    }
    pub fn set_speed(&mut self, s: SurroundSpeed) {
        self.state.speed = s;
    }

    /// Toggle on/off with a ≥500 ms smoothstep ramp; mid-ramp reversals continue
    /// from the current mix value.
    pub fn set_enabled(&mut self, enabled: bool, host_time_ms: f64) {
        let target = if enabled { 1.0 } else { 0.0 };
        if self.state.ramp_target == target && self.state.enabled == enabled {
            let mix = self.enable_mix(host_time_ms);
            if (mix - target).abs() < 1e-6 {
                return;
            }
        }
        let from = self.enable_mix(host_time_ms);
        self.state.enabled = enabled;
        self.state.ramp_target = target;
        self.state.ramp_from = from;
        self.state.ramp_started_host_ms = host_time_ms;
        if enabled && self.state.epoch_host_ms.is_none() {
            self.state.epoch_host_ms = Some(host_time_ms);
        }
    }

    pub fn enable_mix(&self, host_time_ms: f64) -> f64 {
        let elapsed = host_time_ms - self.state.ramp_started_host_ms;
        let t = (elapsed / SURROUND_RAMP_MS).clamp(0.0, 1.0);
        let s = t * t * (3.0 - 2.0 * t);
        self.state.ramp_from + (self.state.ramp_target - self.state.ramp_from) * s
    }

    /// Render one control-rate frame (≥30 Hz recommended).
    pub fn tick(&self, host_time_ms: f64, devices: &[DevicePose]) -> SurroundFrame {
        self.tick_with_energy(host_time_ms, devices, None)
    }

    /// Like [`tick`](Self::tick), with the host's reading of the music for Energy-Reactive.
    pub fn tick_with_energy(
        &self,
        host_time_ms: f64,
        devices: &[DevicePose],
        _energy: Option<EnergyState>,
    ) -> SurroundFrame {
        let enable_mix = self.enable_mix(host_time_ms);
        let floor = intensity_params(self.state.intensity).floor;
        let epoch = self.state.epoch_host_ms.unwrap_or(host_time_ms);
        let ctx = SurroundPresetContext {
            host_time_ms,
            epoch_host_ms: epoch,
            devices,
            intensity: self.state.intensity,
            speed: self.state.speed,
            enable_mix,
            energy: None,
        };
        let sample = sample_preset(self.state.preset_id, &ctx);

        let active: Vec<&DevicePose> = devices.iter().filter(|d| d.active).collect();
        let effective_floor = if active.is_empty() {
            floor
        } else {
            floor.min(0.999 / (active.len() as f64).sqrt())
        };
        let flat = if active.is_empty() {
            0.0
        } else {
            (1.0 / active.len() as f64).sqrt()
        };

        if enable_mix <= 0.001 {
            return SurroundFrame {
                mixes: active
                    .iter()
                    .map(|d| NodeMix {
                        node_id: d.node_id.clone(),
                        gain: flat,
                        pan: 0.0,
                        delay_ms: 0.0,
                        playback_rate: 1.0,
                        low_gain: None,
                        high_gain: None,
                    })
                    .collect(),
                sound_position: sample.position,
                enable_mix,
                floor: effective_floor,
            };
        }

        let mut mixes = render_spatial_mix(
            &SoundObject {
                id: "surround".into(),
                position: sample.position,
                velocity: Some(sample.velocity),
            },
            devices,
            &SpatialMixOptions {
                floor: effective_floor,
                doppler: false,
                ..Default::default()
            },
        );
        if enable_mix < 1.0 {
            for m in mixes.iter_mut() {
                m.gain = m.gain * enable_mix + flat * (1.0 - enable_mix);
            }
        }
        if let Some(mut bass) = bass_node_ids(self.state.preset_id, &ctx) {
            // If nobody can carry bass, everybody does: the low end must never vanish.
            if bass.is_empty() {
                bass = active.iter().map(|d| d.node_id.clone()).collect();
            }
            // Equal-power split of the bass between its speakers; steady, it does not swing.
            let bass_gain = 1.0 / (bass.len() as f64).sqrt();
            for m in mixes.iter_mut() {
                let low = if bass.contains(&m.node_id) {
                    bass_gain
                } else {
                    0.0
                };
                // Fade in from the flat mix, like the broadband gain, so toggling never jumps.
                m.low_gain = Some(low * enable_mix + flat * (1.0 - enable_mix));
                m.high_gain = Some(m.gain);
            }
        }
        SurroundFrame {
            mixes,
            sound_position: sample.position,
            enable_mix,
            floor: effective_floor,
        }
    }
}
