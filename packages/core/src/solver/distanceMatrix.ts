import { delayMsToMeters } from "./speedOfSound";
import type { PairMeasurement } from "./types";

export interface DistanceEdge {
  i: number;
  j: number;
  distanceM: number;
  weight: number;
}

/**
 * Build a weighted undirected distance matrix from pairwise ToA/TDoA-derived
 * delays. Missing pairs stay NaN. Low-confidence edges get low weight.
 */
export function buildDistanceMatrix(
  nodeIds: string[],
  measurements: PairMeasurement[],
  temperatureC = 20,
): { distances: number[][]; weights: number[][]; edges: DistanceEdge[] } {
  const n = nodeIds.length;
  const index = new Map(nodeIds.map((id, i) => [id, i]));
  const distances = Array.from({ length: n }, () => Array.from({ length: n }, () => NaN));
  const weights = Array.from({ length: n }, () => Array.from({ length: n }, () => 0));
  for (let i = 0; i < n; i++) {
    distances[i]![i] = 0;
    weights[i]![i] = 1;
  }

  // Accumulate redundant measurements with confidence-weighted averaging.
  const acc = new Map<string, { sum: number; wSum: number }>();
  for (const m of measurements) {
    const i = index.get(m.fromId);
    const j = index.get(m.toId);
    if (i === undefined || j === undefined || i === j) continue;
    const dist =
      m.distanceM ?? delayMsToMeters(m.delayMs, temperatureC);
    if (!Number.isFinite(dist) || dist < 0) continue;
    const w = Math.max(0, Math.min(1, m.confidence));
    if (w <= 0) continue;
    const a = Math.min(i, j);
    const b = Math.max(i, j);
    const key = `${a}:${b}`;
    const prev = acc.get(key) ?? { sum: 0, wSum: 0 };
    prev.sum += dist * w;
    prev.wSum += w;
    acc.set(key, prev);
  }

  const edges: DistanceEdge[] = [];
  for (const [key, { sum, wSum }] of acc) {
    if (wSum <= 0) continue;
    const [aStr, bStr] = key.split(":");
    const a = Number(aStr);
    const b = Number(bStr);
    const d = sum / wSum;
    distances[a]![b] = d;
    distances[b]![a] = d;
    weights[a]![b] = wSum;
    weights[b]![a] = wSum;
    edges.push({ i: a, j: b, distanceM: d, weight: wSum });
  }

  return { distances, weights, edges };
}
