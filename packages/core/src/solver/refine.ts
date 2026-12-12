import type { DistanceEdge } from "./distanceMatrix";
import type { Vec2 } from "./types";

/** Huber robust loss weight for residual r and scale δ. */
export function huberWeight(r: number, delta: number): number {
  const a = Math.abs(r);
  if (a <= delta) return 1;
  return delta / a;
}

/**
 * Nonlinear least-squares refinement of 2D positions against distance edges.
 * Uses a damped Gauss–Newton / Levenberg–Marquardt style update with Huber
 * weights. Fixes node 0 at origin and node 1 on +X when available to remove
 * rigid motion gauge freedom — unless {@link opts.locked} pins nodes (manual
 * overrides), in which case locked positions stay fixed and free nodes fit
 * around them.
 */
export function refineLayout(
  positions: Vec2[],
  edges: DistanceEdge[],
  opts: {
    maxIterations?: number;
    huberDeltaM?: number;
    tol?: number;
    /** Indices that must not move (manual overrides). */
    locked?: ReadonlySet<number>;
  } = {},
): { positions: Vec2[]; medianResidualM: number } {
  const maxIterations = opts.maxIterations ?? 40;
  const delta = opts.huberDeltaM ?? 0.35;
  const tol = opts.tol ?? 1e-6;
  const locked = opts.locked ?? new Set<number>();
  const n = positions.length;
  if (n === 0 || edges.length === 0) {
    return { positions: positions.map((p) => ({ ...p })), medianResidualM: 0 };
  }

  const pts = positions.map((p) => ({ ...p }));
  const useGauge = locked.size === 0;
  // Gauge: pin node 0 to origin; keep node 1 on +X axis when present.
  if (useGauge) pts[0] = { x: 0, y: 0 };

  let prevCost = Infinity;
  for (let iter = 0; iter < maxIterations; iter++) {
    // Build free variables: unlocked coords (and gauge constraints when unlocked).
    const free: { i: number; axis: "x" | "y" }[] = [];
    for (let i = 0; i < n; i++) {
      if (locked.has(i)) continue;
      if (useGauge && i === 0) continue;
      free.push({ i, axis: "x" });
      if (useGauge && i === 1) {
        // keep on +X for gauge
      } else {
        free.push({ i, axis: "y" });
      }
    }

    const m = free.length;
    const JTJ = Array.from({ length: m }, () => Array.from({ length: m }, () => 0));
    const JTr = Array.from({ length: m }, () => 0);
    const residuals: number[] = [];

    for (const e of edges) {
      const pi = pts[e.i]!;
      const pj = pts[e.j]!;
      const dx = pj.x - pi.x;
      const dy = pj.y - pi.y;
      const dist = Math.hypot(dx, dy) || 1e-9;
      const r = dist - e.distanceM;
      residuals.push(Math.abs(r));
      const w = e.weight * huberWeight(r, delta);
      // d(dist)/d(coord)
      const dxi = -dx / dist;
      const dyi = -dy / dist;
      const dxj = dx / dist;
      const dyj = dy / dist;

      const contrib = (node: number, axis: "x" | "y"): number => {
        if (node === e.i) return axis === "x" ? dxi : dyi;
        if (node === e.j) return axis === "x" ? dxj : dyj;
        return 0;
      };

      for (let a = 0; a < m; a++) {
        const fa = free[a]!;
        const ja = contrib(fa.i, fa.axis);
        if (ja === 0) continue;
        JTr[a]! += w * ja * r;
        for (let b = a; b < m; b++) {
          const fb = free[b]!;
          const jb = contrib(fb.i, fb.axis);
          if (jb === 0) continue;
          const v = w * ja * jb;
          JTJ[a]![b]! += v;
          if (a !== b) JTJ[b]![a]! += v;
        }
      }
    }

    // Damped solve (JTJ + λI) δ = -JTr
    const lambda = 1e-3 * (1 + iter * 0.05);
    for (let i = 0; i < m; i++) JTJ[i]![i]! += lambda;
    const step = solveSymmetric(JTJ, JTr.map((v) => -v));

    for (let a = 0; a < m; a++) {
      const f = free[a]!;
      pts[f.i]![f.axis] += step[a] ?? 0;
    }
    // Re-pin gauge only when no manual locks.
    if (useGauge) {
      const origin = pts[0]!;
      for (const p of pts) {
        p.x -= origin.x;
        p.y -= origin.y;
      }
      origin.x = 0;
      origin.y = 0;
      if (n >= 2) {
        const p1 = pts[1]!;
        const ang = Math.atan2(p1.y, p1.x);
        const c = Math.cos(-ang);
        const s = Math.sin(-ang);
        for (const p of pts) {
          const x = p.x * c - p.y * s;
          const y = p.x * s + p.y * c;
          p.x = x;
          p.y = y;
        }
        if (p1.x < 0) {
          for (const p of pts) p.x = -p.x;
        }
      }
    }

    const cost = residuals.reduce((a, b) => a + b * b, 0);
    if (Math.abs(prevCost - cost) / (prevCost + 1e-9) < tol) break;
    prevCost = cost;
  }

  const finalResiduals = edges.map((e) => {
    const pi = pts[e.i]!;
    const pj = pts[e.j]!;
    return Math.abs(Math.hypot(pj.x - pi.x, pj.y - pi.y) - e.distanceM);
  });
  finalResiduals.sort((a, b) => a - b);
  const mid = Math.floor(finalResiduals.length / 2);
  const medianResidualM =
    finalResiduals.length === 0
      ? 0
      : finalResiduals.length % 2 === 0
        ? (finalResiduals[mid - 1]! + finalResiduals[mid]!) / 2
        : finalResiduals[mid]!;

  return { positions: pts, medianResidualM };
}

/** Dense symmetric positive-definite solve via Gaussian elimination. */
function solveSymmetric(A: number[][], b: number[]): number[] {
  const n = b.length;
  const M = A.map((row, i) => [...row, b[i]!]);
  for (let col = 0; col < n; col++) {
    let pivot = col;
    for (let r = col + 1; r < n; r++) {
      if (Math.abs(M[r]![col]!) > Math.abs(M[pivot]![col]!)) pivot = r;
    }
    if (Math.abs(M[pivot]![col]!) < 1e-12) continue;
    [M[col], M[pivot]] = [M[pivot]!, M[col]!];
    const div = M[col]![col]!;
    for (let c = col; c <= n; c++) M[col]![c]! /= div;
    for (let r = 0; r < n; r++) {
      if (r === col) continue;
      const f = M[r]![col]!;
      for (let c = col; c <= n; c++) M[r]![c]! -= f * M[col]![c]!;
    }
  }
  return M.map((row) => row[n]!);
}
