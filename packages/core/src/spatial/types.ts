import type { Vec2 } from "../solver/types";

export interface DevicePose {
  nodeId: string;
  position: Vec2;
  /** False when offline / degraded — excluded from energy redistribution. */
  active: boolean;
}

export interface SoundObject {
  id: string;
  position: Vec2;
  velocity?: Vec2;
}

export interface NodeMix {
  nodeId: string;
  /** Linear gain 0–1 after floor + equal-power normalization. */
  gain: number;
  /** Optional stereo pan -1..1 (mono devices ignore). */
  pan: number;
  /** Optional delay ms (distance / Doppler hooks). */
  delayMs: number;
  /** Optional playback rate for Doppler (1 = none). */
  playbackRate: number;
}

export interface SpatialMixOptions {
  /** Minimum gain floor for every active node (e.g. 0.25–0.35). */
  floor?: number;
  /** Distance attenuation reference (meters). */
  refDistanceM?: number;
  /** Rolloff exponent for distance attenuation. */
  rolloff?: number;
  /** Enable Doppler pitch shift. */
  doppler?: boolean;
  /** Speed of sound for Doppler (m/s). */
  speedOfSoundMs?: number;
  /** Max delay clamp (ms). */
  maxDelayMs?: number;
}
