import { defaultChirpSpec } from "../dsp/chirp";
import { huberWeight } from "./refine";
import type { Vec2 } from "./types";

/** One speaker with a known position that heard the new device, and how far it says it is. */
export interface PlacementAnchor {
  position: Vec2;
  /** Distance to the new device in metres (flight time x speed of sound). */
  distanceM: number;
  /** 0 to 1: how much to trust this reading. */
  weight: number;
}

export interface Placement {
  position: Vec2;
  /** Rough 1-sigma position error in metres. */
  uncertaintyM: number;
}

/**
 * Where is the new device? Each anchor says "it is this far from me", so the device sits where
 * those circles cross. With noisy readings the circles do not meet exactly, so this finds the
 * spot that fits them best, trusting confident readings more and letting one wild reading count
 * for less (Huber weights, like the full layout solver).
 *
 * Existing speakers are inputs only: nothing here moves them. With just two anchors the circles
 * cross in two mirrored places; `prior` (usually the middle of the room) picks the nearer one.
 * Returns null when there is nothing to go on (fewer than two usable readings).
 */
export function placeDevice(
  anchors: readonly PlacementAnchor[],
  prior: Vec2,
  opts: { maxIterations?: number; huberDeltaM?: number } = {},
): Placement | null {
  const use = anchors.filter(
    (a) =>
      Number.isFinite(a.distanceM) &&
      a.distanceM > 0 &&
      Number.isFinite(a.weight) &&
      a.weight > 0 &&
      Number.isFinite(a.position.x) &&
      Number.isFinite(a.position.y),
  );
  if (use.length < 2) return null;
  const maxIterations = opts.maxIterations ?? 60;
  const delta = opts.huberDeltaM ?? 0.35;

  // Start between the anchors, nudged toward the prior so the right mirror image is found.
  const wSum = use.reduce((s, a) => s + a.weight, 0);
  const cx = use.reduce((s, a) => s + a.position.x * a.weight, 0) / wSum;
  const cy = use.reduce((s, a) => s + a.position.y * a.weight, 0) / wSum;
  let px = cx + (prior.x - cx) * 0.5 + 1e-3;
  let py = cy + (prior.y - cy) * 0.5 + 1e-3;
  if (Math.hypot(px - cx, py - cy) < 0.05) py += 0.05;

  let lambda = 1e-3;
  const cost = (x: number, y: number) =>
    use.reduce((s, a) => {
      const r = Math.hypot(x - a.position.x, y - a.position.y) - a.distanceM;
      return s + a.weight * huberWeight(r, delta) * r * r;
    }, 0);
  let current = cost(px, py);

  for (let it = 0; it < maxIterations; it++) {
    let a11 = 0;
    let a12 = 0;
    let a22 = 0;
    let b1 = 0;
    let b2 = 0;
    for (const a of use) {
      const dx = px - a.position.x;
      const dy = py - a.position.y;
      const d = Math.max(1e-6, Math.hypot(dx, dy));
      const r = d - a.distanceM;
      const w = a.weight * huberWeight(r, delta);
      const jx = dx / d;
      const jy = dy / d;
      a11 += w * jx * jx;
      a12 += w * jx * jy;
      a22 += w * jy * jy;
      b1 += w * jx * r;
      b2 += w * jy * r;
    }
    // Damped step (Levenberg-Marquardt); retry with more damping if it does not help.
    let improved = false;
    for (let tries = 0; tries < 8 && !improved; tries++) {
      const m11 = a11 * (1 + lambda) + 1e-9;
      const m22 = a22 * (1 + lambda) + 1e-9;
      const det = m11 * m22 - a12 * a12;
      if (Math.abs(det) < 1e-12) {
        lambda *= 10;
        continue;
      }
      const sx = (m22 * b1 - a12 * b2) / det;
      const sy = (m11 * b2 - a12 * b1) / det;
      const nx = px - sx;
      const ny = py - sy;
      const next = cost(nx, ny);
      if (next <= current) {
        const gain = current - next;
        px = nx;
        py = ny;
        current = next;
        lambda = Math.max(1e-6, lambda / 3);
        improved = true;
        if (gain < 1e-12) it = maxIterations;
      } else {
        lambda *= 5;
      }
    }
    if (!improved) break;
  }

  const rms = Math.sqrt(
    use.reduce((s, a) => {
      const r = Math.hypot(px - a.position.x, py - a.position.y) - a.distanceM;
      return s + r * r;
    }, 0) / use.length,
  );
  return { position: { x: px, y: py }, uncertaintyM: Math.max(0.05, rms) };
}

/** Time to give the target before its first chirp, so everyone is listening. */
const PREP_LEAD_MS = 500;
/** One chirp plus a guard gap. */
const SLOT_MS = 450;

/**
 * The chirp schedule for measuring one new device: only that device plays, twice. Everyone else
 * just listens, so the whole thing is over in about a second and a half.
 */
export function buildSingleDeviceSchedule(
  nodeId: string,
  startHostMs: number,
  reps = 2,
): { schedule: Array<{ nodeId: string; hostTimeMs: number; rep: number }>; chirpSpec: ReturnType<typeof defaultChirpSpec>; totalMs: number } {
  const schedule = Array.from({ length: reps }, (_, rep) => ({
    nodeId,
    hostTimeMs: startHostMs + PREP_LEAD_MS + rep * SLOT_MS,
    rep,
  }));
  return { schedule, chirpSpec: defaultChirpSpec(), totalMs: PREP_LEAD_MS + reps * SLOT_MS };
}
