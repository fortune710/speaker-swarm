import type { NodeMix } from "../spatial/types";

/**
 * Throw-to-Hand-Off: a swipe toward a speaker "tosses the spotlight" to it. The target gets the
 * emphasis, everyone else rests at the floor, and after a few seconds it eases back to whatever
 * the room was doing.
 */
export const SPOTLIGHT_TIMING = {
  /** Time to move the emphasis onto the target (quick, so the swipe feels answered). */
  rampMs: 250,
  /** How long the target keeps it. */
  holdMs: 3000,
  /** Slow ease back; slow enough that no speaker changes more than 3 dB in 100 ms. */
  releaseMs: 2500,
} as const;

const smooth = (t: number) => {
  const c = Math.min(1, Math.max(0, t));
  return c * c * (3 - 2 * c);
};

/** 0 (no spotlight) to 1 (full), `elapsedMs` after the swipe. */
export function spotlightEnvelope(
  elapsedMs: number,
  timing: { rampMs: number; holdMs: number; releaseMs: number } = SPOTLIGHT_TIMING,
): number {
  if (elapsedMs <= 0) return 0;
  const { rampMs, holdMs, releaseMs } = timing;
  if (elapsedMs < rampMs) return smooth(elapsedMs / rampMs);
  if (elapsedMs < rampMs + holdMs) return 1;
  return smooth(1 - (elapsedMs - rampMs - holdMs) / releaseMs);
}

/** Total time a spotlight lasts. */
export const spotlightDurationMs = (t = SPOTLIGHT_TIMING) => t.rampMs + t.holdMs + t.releaseMs;

/**
 * Blend a frame of mixes toward "target speakers on, others at the floor", by power, so the total
 * loudness never changes and no speaker drops below the floor. `envelope` 0 returns the mixes
 * unchanged. Does not modify its input.
 */
export function applySpotlight(
  mixes: readonly NodeMix[],
  targetIds: readonly string[],
  envelope: number,
  floor: number,
): NodeMix[] {
  const out = mixes.map((m) => ({ ...m }));
  const e = Math.min(1, Math.max(0, envelope));
  const targets = new Set(targetIds);
  const nTarget = out.filter((m) => targets.has(m.nodeId)).length;
  if (e === 0 || nTarget === 0 || out.length === 0) return out;

  const n = out.length;
  const f = Math.min(floor, 0.999 / Math.sqrt(n));
  const others = n - nTarget;
  // The targets split what is left of the power after everyone else takes the floor.
  const targetGain = Math.sqrt(Math.max(f * f, (1 - others * f * f) / nTarget));
  for (const m of out) {
    const s = targets.has(m.nodeId) ? targetGain : f;
    m.gain = Math.sqrt((1 - e) * m.gain * m.gain + e * s * s);
    // Smart Zone Split: the mids and highs follow the spotlight, the bass stays steady.
    if (m.highGain !== undefined) m.highGain = m.gain;
  }
  return out;
}
