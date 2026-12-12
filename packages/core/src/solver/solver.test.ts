import { describe, expect, test } from "bun:test";
import { solveLayout, applyLayoutTransform } from "./layoutSolver";
import { metersToDelayMs } from "./speedOfSound";
import { estimateOutputLatencyMs, clampTrim, effectiveOutputOffsetMs } from "./latency";
import type { PairMeasurement, Vec2 } from "./types";

function dist(a: Vec2, b: Vec2): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

function syntheticMeasurements(
  truth: Record<string, Vec2>,
  noiseM = 0.05,
  rng: () => number = Math.random,
): PairMeasurement[] {
  const ids = Object.keys(truth);
  const out: PairMeasurement[] = [];
  for (let i = 0; i < ids.length; i++) {
    for (let j = i + 1; j < ids.length; j++) {
      const a = ids[i]!;
      const b = ids[j]!;
      const d = dist(truth[a]!, truth[b]!) + (rng() - 0.5) * 2 * noiseM;
      const conf = 0.7 + rng() * 0.3;
      out.push({
        fromId: a,
        toId: b,
        delayMs: metersToDelayMs(Math.max(0.01, d)),
        confidence: conf,
      });
      // Optional reverse with lower confidence outlier occasionally
      if (rng() < 0.1) {
        out.push({
          fromId: b,
          toId: a,
          delayMs: metersToDelayMs(Math.max(0.01, d + 2)),
          confidence: 0.2,
        });
      }
    }
  }
  return out;
}

function mulberry32(seed: number): () => number {
  return () => {
    let t = (seed += 0x6d2b79f5);
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

describe("layout solver fallbacks", () => {
  test("1 device returns origin point", () => {
    const r = solveLayout({ nodeIds: ["a"], measurements: [] });
    expect(r.mode).toBe("point");
    expect(r.nodes[0]!.position).toEqual({ x: 0, y: 0 });
  });

  test("2 devices return 1D line", () => {
    const r = solveLayout({
      nodeIds: ["a", "b"],
      measurements: [
        { fromId: "a", toId: "b", delayMs: metersToDelayMs(2), confidence: 1 },
      ],
    });
    expect(r.mode).toBe("line");
    expect(r.nodes[0]!.position.x).toBeCloseTo(0, 5);
    expect(r.nodes[1]!.position.x).toBeCloseTo(2, 1);
  });
});

describe("layout solver accuracy simulation", () => {
  test("≥100 randomized rooms: median error ≤0.5 m, solve <1s for 15 devices", () => {
    const errors: number[] = [];
    let maxSolve15 = 0;
    for (let trial = 0; trial < 120; trial++) {
      const rng = mulberry32(1000 + trial);
      const n = 3 + Math.floor(rng() * 13); // 3..15
      const truth: Record<string, Vec2> = {};
      const ids: string[] = [];
      for (let i = 0; i < n; i++) {
        const id = `n${i}`;
        ids.push(id);
        truth[id] = { x: rng() * 10, y: rng() * 10 };
      }
      const measurements = syntheticMeasurements(truth, 0.08, rng);
      const result = solveLayout({ nodeIds: ids, measurements });
      if (n === 15) maxSolve15 = Math.max(maxSolve15, result.solveTimeMs);

      // Procrustes: align solved to truth (rigid + optional reflection)
      const solved = Object.fromEntries(
        result.nodes.map((node) => [node.nodeId, node.position]),
      );
      const aligned = bestAlign(ids, truth, solved);
      for (const id of ids) {
        errors.push(dist(truth[id]!, aligned[id]!));
      }
    }
    errors.sort((a, b) => a - b);
    const median = errors[Math.floor(errors.length / 2)]!;
    expect(median).toBeLessThanOrEqual(0.5);
    expect(maxSolve15).toBeLessThan(1000);
  });
});

describe("layout transform", () => {
  test("flip/rotate changes positions", () => {
    const base = solveLayout({
      nodeIds: ["a", "b", "c"],
      measurements: [
        { fromId: "a", toId: "b", delayMs: metersToDelayMs(2), confidence: 1 },
        { fromId: "a", toId: "c", delayMs: metersToDelayMs(2), confidence: 1 },
        { fromId: "b", toId: "c", delayMs: metersToDelayMs(2), confidence: 1 },
      ],
    });
    const flipped = applyLayoutTransform(base.nodes, {
      rotationRad: Math.PI / 2,
      flipX: true,
      flipY: false,
    });
    expect(flipped[0]!.position).not.toEqual(base.nodes[0]!.position);
  });
});

describe("latency helpers", () => {
  test("estimates median loopback latency", () => {
    const ms = estimateOutputLatencyMs([
      { emitHostMs: 0, detectHostMs: 120, confidence: 0.9 },
      { emitHostMs: 0, detectHostMs: 125, confidence: 0.8 },
      { emitHostMs: 0, detectHostMs: 400, confidence: 0.1 },
    ]);
    expect(ms).toBeGreaterThan(100);
    expect(ms).toBeLessThan(130);
  });

  test("trim clamps to ±50 ms", () => {
    expect(clampTrim(80)).toBe(50);
    expect(clampTrim(-80)).toBe(-50);
    expect(effectiveOutputOffsetMs({ measuredOutputLatencyMs: 100, delayTrimMs: 12.4 })).toBe(
      112,
    );
  });
});

/** Align solved coords to truth via centering + Procrustes (with reflection). */
function bestAlign(
  ids: string[],
  truth: Record<string, Vec2>,
  solved: Record<string, Vec2>,
): Record<string, Vec2> {
  const tMean = mean(ids.map((id) => truth[id]!));
  const sMean = mean(ids.map((id) => solved[id]!));
  const T = ids.map((id) => ({
    x: truth[id]!.x - tMean.x,
    y: truth[id]!.y - tMean.y,
  }));
  const S = ids.map((id) => ({
    x: solved[id]!.x - sMean.x,
    y: solved[id]!.y - sMean.y,
  }));

  let best: Record<string, Vec2> | null = null;
  let bestErr = Infinity;
  for (const reflect of [1, -1]) {
    // 2D Kabsch: R = argmin ||T - S R||
    let xx = 0;
    let xy = 0;
    let yx = 0;
    let yy = 0;
    for (let i = 0; i < ids.length; i++) {
      xx += S[i]!.x * T[i]!.x;
      xy += S[i]!.x * T[i]!.y;
      yx += S[i]!.y * T[i]!.x * reflect;
      yy += S[i]!.y * T[i]!.y * reflect;
    }
    const ang = Math.atan2(xy - yx, xx + yy);
    const c = Math.cos(ang);
    const s = Math.sin(ang);
    const out: Record<string, Vec2> = {};
    let err = 0;
    for (let i = 0; i < ids.length; i++) {
      const sx = S[i]!.x;
      const sy = S[i]!.y * reflect;
      const x = sx * c - sy * s + tMean.x;
      const y = sx * s + sy * c + tMean.y;
      out[ids[i]!] = { x, y };
      err += dist(truth[ids[i]!]!, { x, y });
    }
    if (err < bestErr) {
      bestErr = err;
      best = out;
    }
  }
  return best!;
}

function mean(pts: Vec2[]): Vec2 {
  const s = pts.reduce((a, p) => ({ x: a.x + p.x, y: a.y + p.y }), { x: 0, y: 0 });
  return { x: s.x / pts.length, y: s.y / pts.length };
}
