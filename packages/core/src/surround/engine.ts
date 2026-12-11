import { renderSpatialMix } from "../spatial/mixer";
import type { DevicePose, NodeMix } from "../spatial/types";
import {
  INTENSITY_PARAMS,
  PRESETS,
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
  epochHostMs: number;
  /** Host time when enable/disable last toggled. */
  rampStartedHostMs: number;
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
    epochHostMs: 0,
    rampStartedHostMs: 0,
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
   */
  setEnabled(enabled: boolean, hostTimeMs: number): void {
    if (enabled === this.state.enabled && this.enableMix(hostTimeMs) === (enabled ? 1 : 0)) {
      return;
    }
    this.state.enabled = enabled;
    this.state.rampTarget = enabled ? 1 : 0;
    this.state.rampStartedHostMs = hostTimeMs;
    if (enabled && this.state.epochHostMs === 0) {
      this.state.epochHostMs = hostTimeMs;
    }
  }

  enableMix(hostTimeMs: number): number {
    const elapsed = hostTimeMs - this.state.rampStartedHostMs;
    const t = Math.max(0, Math.min(1, elapsed / SURROUND_RAMP_MS));
    // Smoothstep
    const s = t * t * (3 - 2 * t);
    return this.state.rampTarget === 1 ? s : 1 - s;
  }

  /**
   * Render one control-rate frame (≥30 Hz recommended).
   */
  tick(hostTimeMs: number, devices: DevicePose[]): SurroundFrame {
    const enableMix = this.enableMix(hostTimeMs);
    const floor = INTENSITY_PARAMS[this.state.intensity].floor;
    const preset = PRESETS[this.state.presetId] ?? PRESETS.noop;
    const sample = preset.sample({
      hostTimeMs,
      epochHostMs: this.state.epochHostMs || hostTimeMs,
      devices,
      intensity: this.state.intensity,
      speed: this.state.speed,
      enableMix,
    });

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

    return { mixes, soundPosition: sample.position, enableMix, floor: effectiveFloor };
  }
}
