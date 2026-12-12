import type { DevicePose, NodeMix, SoundObject, SpatialMixOptions } from "./types";

const DEFAULTS: Required<SpatialMixOptions> = {
  floor: 0.3,
  refDistanceM: 1,
  rolloff: 1,
  doppler: false,
  speedOfSoundMs: 343,
  maxDelayMs: 40,
};

/**
 * Pure deterministic spatial renderer.
 * Equal-power (constant-power) panning: sum of squared gains is conserved
 * (±1%) after floor redistribution.
 */
export function renderSpatialMix(
  sound: SoundObject,
  devices: DevicePose[],
  options: SpatialMixOptions = {},
): NodeMix[] {
  const opts = { ...DEFAULTS, ...options };
  const active = devices.filter((d) => d.active);
  if (active.length === 0) return [];

  const raw = active.map((d) => {
    const dx = d.position.x - sound.position.x;
    const dy = d.position.y - sound.position.y;
    const dist = Math.hypot(dx, dy);
    const atten = distanceAttenuation(dist, opts.refDistanceM, opts.rolloff);
    // Proximity weight: closer → louder (inverse distance with soft knee)
    const proximity = 1 / (1 + dist);
    const weight = atten * proximity;
    const delayMs = Math.min(opts.maxDelayMs, (dist / opts.speedOfSoundMs) * 1000);
    let playbackRate = 1;
    if (opts.doppler && sound.velocity) {
      // Radial velocity of source toward listener (device)
      const inv = dist > 1e-6 ? 1 / dist : 0;
      const vr = (sound.velocity.x * dx + sound.velocity.y * dy) * inv;
      // Approaching source (negative vr when source moves toward device) raises pitch
      playbackRate = opts.speedOfSoundMs / (opts.speedOfSoundMs + vr);
      playbackRate = Math.max(0.5, Math.min(2, playbackRate));
    }
    return { nodeId: d.nodeId, weight, delayMs, playbackRate, dx, dy };
  });

  // Pass raw weights; applyFloorEqualPower equal-power-normalizes + floor.
  const gains = applyFloorEqualPower(
    raw.map((r) => r.weight),
    opts.floor,
  );

  return raw.map((r, i) => ({
    nodeId: r.nodeId,
    gain: gains[i]!,
    pan: Math.max(-1, Math.min(1, r.dx / (Math.abs(r.dx) + Math.abs(r.dy) + 1e-6))),
    delayMs: r.delayMs,
    playbackRate: r.playbackRate,
  }));
}

export function distanceAttenuation(
  distanceM: number,
  refDistanceM: number,
  rolloff: number,
): number {
  const d = Math.max(distanceM, refDistanceM * 0.1);
  return Math.pow(refDistanceM / d, rolloff);
}

/**
 * Raise any gain below `floor`, preserving equal-power (Σ g² ≈ 1) when
 * mathematically possible. For large N where N·floor² > 1, the effective
 * floor is capped at 1/√N so every node stays ≥ effective floor and
 * Σ g² remains 1 (±1%).
 */
export function applyFloorEqualPower(gains: number[], floor: number): number[] {
  if (gains.length === 0) return [];
  const n = gains.length;
  const maxFloor = 1 / Math.sqrt(n);
  const effectiveFloor = Math.min(floor, maxFloor * 0.999);
  // Start from equal-power normalized weights
  const energy0 = gains.reduce((s, g) => s + g * g, 0) || 1;
  let out = gains.map((g) => g / Math.sqrt(energy0));
  out = out.map((g) => Math.max(effectiveFloor, g));
  const energy = out.reduce((s, g) => s + g * g, 0) || 1;
  // If already at/under target, scale up to restore Σ g² = 1 without
  // breaking the floor (scale ≥ 1).
  if (energy <= 1) {
    const scale = Math.sqrt(1 / energy);
    return out.map((g) => g * scale);
  }
  // Excess energy: pull non-floor nodes down until Σ g² = 1, never below floor.
  let guarded = out.map((g) => g);
  for (let iter = 0; iter < 8; iter++) {
    const e = guarded.reduce((s, g) => s + g * g, 0);
    if (Math.abs(e - 1) < 0.01) break;
    const scale = Math.sqrt(1 / e);
    guarded = guarded.map((g) => Math.max(effectiveFloor, g * scale));
  }
  return guarded;
}

/** Σ g² should be ~1 (±1%). */
export function sumSquares(gains: number[]): number {
  return gains.reduce((s, g) => s + g * g, 0);
}
