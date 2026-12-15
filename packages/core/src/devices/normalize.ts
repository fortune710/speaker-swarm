/** One microphone's reading of one speaker's calibration chirp. */
export interface LevelObservation {
  emitterNodeId: string;
  receiverNodeId: string;
  levelDb: number;
}

/**
 * "Match volumes": work out how far to turn each speaker down so they all sound equally loud.
 *
 * Each reading is first corrected for distance (sound spreads out as 1/d, so a speaker twice as
 * far away reads 6 dB lower), giving the speaker's level as if the mic were 1 m away. Averaging
 * over every microphone that heard it cancels most of the mic-to-mic differences. Every speaker
 * is then turned down to the quietest one. It never boosts, so it cannot clip, and never cuts by
 * more than `maxCutDb`.
 *
 * Returns linear gains (≤ 1) for the speakers it could measure; others are left out.
 */
export function computeLevelGains(
  obs: readonly LevelObservation[],
  positions: Record<string, { x: number; y: number }>,
  opts: { maxCutDb?: number; minDistanceM?: number } = {},
): Record<string, number> {
  const maxCutDb = opts.maxCutDb ?? 18;
  const minDistanceM = opts.minDistanceM ?? 0.3;

  const sums = new Map<string, { total: number; n: number }>();
  for (const o of obs) {
    // A speaker hearing itself tells us about its own output path, not how loud it is in the room.
    if (o.emitterNodeId === o.receiverNodeId) continue;
    const e = positions[o.emitterNodeId];
    const r = positions[o.receiverNodeId];
    if (!e || !r || !Number.isFinite(o.levelDb)) continue;
    const d = Math.max(minDistanceM, Math.hypot(e.x - r.x, e.y - r.y));
    const atOneMetre = o.levelDb + 20 * Math.log10(d);
    const s = sums.get(o.emitterNodeId) ?? { total: 0, n: 0 };
    s.total += atOneMetre;
    s.n += 1;
    sums.set(o.emitterNodeId, s);
  }
  if (sums.size === 0) return {};

  const levels = new Map<string, number>();
  for (const [id, s] of sums) levels.set(id, s.total / s.n);
  const quietest = Math.min(...levels.values());

  const gains: Record<string, number> = {};
  for (const [id, level] of levels) {
    const cutDb = Math.max(-maxCutDb, quietest - level); // ≤ 0
    gains[id] = Math.pow(10, cutDb / 20);
  }
  return gains;
}
