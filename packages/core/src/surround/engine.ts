import { renderSpatialMix } from "../spatial/mixer";
import type { DevicePose, NodeMix } from "../spatial/types";
import {
  INTENSITY_PARAMS,
  PRESETS,
  type EnergyState,
  type SurroundIntensity,
  type SurroundPresetId,
  type SurroundSpeed,
} from "./presets";

/** Minimum enable/disable ramp (ms) — DEF-208. */
export const SURROUND_RAMP_MS = 500;

export interface SurroundState {
  enabled: boolean;
  presetId: SurroundPresetId;
  intensity: SurroundIntensity;
  speed: SurroundSpeed;
  /** null until first enable — distinguishes unset from epoch 0. */
  epochHostMs: number | null;
  /** Host time when enable/disable last toggled. */
  rampStartedHostMs: number;
  /** Enable-mix value at ramp start (for smooth mid-ramp reversals). */
  rampFrom: number;
  /** Target enable (0 or 1) after ramp. */
  rampTarget: 0 | 1;
}

export interface SurroundFrame {
  mixes: NodeMix[];
  soundPosition: { x: number; y: number };
  enableMix: number;
  floor: number;
}

/**
 * Dynamic Surround Fluctuation engine.
 * Deterministic from shared host time so all nodes stay coherent.
 */
export class SurroundEngine {
  private state: SurroundState = {
    enabled: false,
    presetId: "gentle_drift",
    intensity: "subtle",
    speed: "medium",
    epochHostMs: null,
    rampStartedHostMs: 0,
    rampFrom: 0,
    rampTarget: 0,
  };

  getState(): SurroundState {
    return { ...this.state };
  }

  setPreset(id: SurroundPresetId): void {
    if (!(id in PRESETS)) return;
    this.state.presetId = id;
  }

  setIntensity(intensity: SurroundIntensity): void {
    this.state.intensity = intensity;
  }

  setSpeed(speed: SurroundSpeed): void {
    this.state.speed = speed;
  }

  /**
   * Toggle surround on/off with ≥500 ms equal-power ramp.
   * Mid-ramp reversals continue from the current mix value.
   */
  setEnabled(enabled: boolean, hostTimeMs: number): void {
    const target: 0 | 1 = enabled ? 1 : 0;
    if (this.state.rampTarget === target && this.state.enabled === enabled) {
      const mix = this.enableMix(hostTimeMs);
      if (Math.abs(mix - target) < 1e-6) return;
    }
    const from = this.enableMix(hostTimeMs);
    this.state.enabled = enabled;
    this.state.rampTarget = target;
    this.state.rampFrom = from;
    this.state.rampStartedHostMs = hostTimeMs;
    if (enabled && this.state.epochHostMs === null) {
      this.state.epochHostMs = hostTimeMs;
    }
  }

  enableMix(hostTimeMs: number): number {
    const elapsed = hostTimeMs - this.state.rampStartedHostMs;
    const t = Math.max(0, Math.min(1, elapsed / SURROUND_RAMP_MS));
    const s = t * t * (3 - 2 * t);
    return this.state.rampFrom + (this.state.rampTarget - this.state.rampFrom) * s;
  }

  /**
   * Render one control-rate frame (≥30 Hz recommended).
   */
  tick(hostTimeMs: number, devices: DevicePose[], energy?: EnergyState): SurroundFrame {
    const enableMix = this.enableMix(hostTimeMs);
    const floor = INTENSITY_PARAMS[this.state.intensity].floor;
    const preset = PRESETS[this.state.presetId] ?? PRESETS.noop;
    const epoch = this.state.epochHostMs ?? hostTimeMs;
    const ctx = {
      hostTimeMs,
      epochHostMs: epoch,
      devices,
      intensity: this.state.intensity,
      speed: this.state.speed,
      enableMix,
      energy,
    };
    const sample = preset.sample(ctx);

    const active = devices.filter((d) => d.active);
    const effectiveFloor =
      active.length > 0 ? Math.min(floor, 0.999 / Math.sqrt(active.length)) : floor;
    const flat = active.length ? Math.sqrt(1 / active.length) : 0;

    if (enableMix <= 0.001) {
      return {
        mixes: active.map((d) => ({
          nodeId: d.nodeId,
          gain: flat,
          pan: 0,
          delayMs: 0,
          playbackRate: 1,
        })),
        soundPosition: sample.position,
        enableMix,
        floor: effectiveFloor,
      };
    }

    const mixes = renderSpatialMix(
      {
        id: "surround",
        position: sample.position,
        velocity: sample.velocity,
      },
      devices,
      { floor: effectiveFloor, doppler: false },
    );

    // Crossfade toward flat when ramping
    if (enableMix < 1) {
      for (const m of mixes) {
        m.gain = m.gain * enableMix + flat * (1 - enableMix);
      }
    }

    if (preset.zones) {
      const zones = preset.zones(ctx);
      const activeIds = new Set(active.map((d) => d.nodeId));
      let bass = zones.bassNodeIds.filter((id) => activeIds.has(id));
      // If nobody can carry bass, everybody does: the low end must never vanish from the room.
      if (bass.length === 0) bass = [...activeIds];
      const bassSet = new Set(bass);
      // Equal-power split of the bass between its speakers; steady, it does not swing.
      const bassGain = 1 / Math.sqrt(bass.length);
      for (const m of mixes) {
        const low = bassSet.has(m.nodeId) ? bassGain : 0;
        // Fade in from the flat mix, like the broadband gain does, so toggling never jumps.
        m.lowGain = low * enableMix + flat * (1 - enableMix);
        m.highGain = m.gain;
      }
    }

    return { mixes, soundPosition: sample.position, enableMix, floor: effectiveFloor };
  }
}
