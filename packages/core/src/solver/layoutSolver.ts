import { buildDistanceMatrix } from "./distanceMatrix";
import { classicalMds } from "./mds";
import { refineLayout } from "./refine";
import type {
  LayoutNode,
  LayoutTransform,
  PairMeasurement,
  SolveOptions,
  SolveResult,
  Vec2,
} from "./types";

export interface SolverInput {
  nodeIds: string[];
  measurements: PairMeasurement[];
  /** Per-node measured output latency (ms) already removed from delays preferred. */
  outputLatencyMs?: Record<string, number>;
  /** Existing manual overrides — preserved and not overwritten. */
  manualOverrides?: Record<string, Vec2>;
  options?: SolveOptions;
}

/**
 * Relative 2D room layout solver from pairwise ToA/TDoA measurements.
 *
 * Conventions:
 * - Node 0 (first id) is fixed at the origin after gauge fixing.
 * - Node 1 lies on the +X axis when ≥2 devices are present.
 * - Mirror ambiguity remains; callers may apply {@link applyLayoutTransform}.
 *
 * Fallbacks:
 * - 0 devices → empty
 * - 1 device → origin point
 * - 2 devices → 1D line on +X using the best available distance
 */
function nowMs(): number {
  return Date.now();
}

export function solveLayout(input: SolverInput): SolveResult {
  const t0 = nowMs();
  const temperatureC = input.options?.temperatureC ?? 20;
  const ids = [...input.nodeIds];
  const manuals = input.manualOverrides ?? {};

  if (ids.length === 0) {
    return finish([], 0, t0, "empty");
  }

  if (ids.length === 1) {
    const id = ids[0]!;
    const pos = manuals[id] ?? { x: 0, y: 0 };
    return finish(
      [
        {
          nodeId: id,
          position: { ...pos },
          uncertaintyM: 0,
          calibrated: false,
          manualOverride: id in manuals,
        },
      ],
      0,
      t0,
      "point",
      "Single device placed at origin (or manual override).",
    );
  }

  if (ids.length === 2) {
    const [a, b] = ids as [string, string];
    const { edges } = buildDistanceMatrix(ids, input.measurements, temperatureC);
    const d = edges[0]?.distanceM ?? 1;
    const posA = manuals[a] ?? { x: 0, y: 0 };
    const posB =
      manuals[b] ??
      (manuals[a]
        ? { x: posA.x + d, y: posA.y }
        : { x: d, y: 0 });
    const nodes: LayoutNode[] = [
      {
        nodeId: a,
        position: { ...posA },
        uncertaintyM: 0.15,
        calibrated: edges.length > 0,
        manualOverride: a in manuals,
      },
      {
        nodeId: b,
        position: { ...posB },
        uncertaintyM: 0.25,
        calibrated: edges.length > 0,
        manualOverride: b in manuals,
      },
    ];
    const residual =
      edges.length === 0
        ? 0
        : Math.abs(Math.hypot(posB.x - posA.x, posB.y - posA.y) - d);
    return finish(
      nodes,
      residual,
      t0,
      "line",
      "Two-device fallback: 1D line. Add a third device for 2D.",
    );
  }

  const { distances, edges } = buildDistanceMatrix(
    ids,
    input.measurements,
    temperatureC,
  );
  const init = classicalMds(distances, 2);
  const locked = new Set<number>();
  // Seed manual overrides into the initial guess and lock them during refine.
  for (let i = 0; i < ids.length; i++) {
    const id = ids[i]!;
    if (manuals[id]) {
      init[i] = { ...manuals[id]! };
      locked.add(i);
    }
  }

  const refined = refineLayout(init, edges, {
    maxIterations: input.options?.maxIterations,
    huberDeltaM: input.options?.huberDeltaM,
    tol: input.options?.tol,
    locked,
  });

  const nodes: LayoutNode[] = ids.map((id, i) => {
    const overridden = id in manuals;
    const position = refined.positions[i]!;
    const uncertaintyM = estimateUncertainty(i, edges, refined.positions);
    return {
      nodeId: id,
      position: { ...position },
      uncertaintyM,
      calibrated: edges.length >= ids.length - 1,
      manualOverride: overridden,
    };
  });

  // Residuals/uncertainty already reflect final coordinates (locks honored).
  return finish(
    nodes,
    refined.medianResidualM,
    t0,
    "mds",
    "Relative layout; mirror/rotation ambiguity may be flipped in the UI.",
  );
}

function estimateUncertainty(
  i: number,
  edges: { i: number; j: number; distanceM: number; weight: number }[],
  positions: Vec2[],
): number {
  const related = edges.filter((e) => e.i === i || e.j === i);
  if (related.length === 0) return 2;
  let acc = 0;
  let wSum = 0;
  for (const e of related) {
    const pi = positions[e.i]!;
    const pj = positions[e.j]!;
    const r = Math.abs(Math.hypot(pj.x - pi.x, pj.y - pi.y) - e.distanceM);
    const w = Math.max(1e-3, e.weight);
    acc += r / w;
    wSum += 1;
  }
  return Math.min(3, Math.max(0.05, (acc / wSum) * 1.5 + 0.1 / Math.sqrt(related.length)));
}

function finish(
  nodes: LayoutNode[],
  medianResidualM: number,
  t0: number,
  mode: SolveResult["mode"],
  ambiguityNote?: string,
): SolveResult {
  return {
    nodes,
    medianResidualM,
    solveTimeMs: nowMs() - t0,
    mode,
    ambiguityNote,
  };
}

/** Apply flip/rotate controls for mirror ambiguity (broadcast to clients). */
export function applyLayoutTransform(
  nodes: LayoutNode[],
  transform: LayoutTransform,
): LayoutNode[] {
  const c = Math.cos(transform.rotationRad);
  const s = Math.sin(transform.rotationRad);
  return nodes.map((n) => {
    let x = n.position.x * c - n.position.y * s;
    let y = n.position.x * s + n.position.y * c;
    if (transform.flipX) x = -x;
    if (transform.flipY) y = -y;
    return { ...n, position: { x, y } };
  });
}

/** Merge a solver result with locked manual overrides. */
export function mergeManualOverrides(
  solved: LayoutNode[],
  manuals: Record<string, Vec2>,
): LayoutNode[] {
  return solved.map((n) =>
    n.nodeId in manuals
      ? {
          ...n,
          position: { ...manuals[n.nodeId]! },
          manualOverride: true,
        }
      : n,
  );
}
