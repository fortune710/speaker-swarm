import type { Vec2 } from "./types";

/** Classic MDS from a (possibly incomplete) distance matrix. Missing = NaN. */
export function classicalMds(distances: number[][], dim = 2): Vec2[] {
  const n = distances.length;
  if (n === 0) return [];
  if (n === 1) return [{ x: 0, y: 0 }];

  // Fill missing distances via Floyd–Warshall on observed edges.
  const D = distances.map((row) => row.map((v) => (Number.isFinite(v) ? v : Infinity)));
  for (let k = 0; k < n; k++) {
    for (let i = 0; i < n; i++) {
      for (let j = 0; j < n; j++) {
        const via = D[i]![k]! + D[k]![j]!;
        if (via < D[i]![j]!) D[i]![j] = via;
      }
    }
  }
  for (let i = 0; i < n; i++) {
    for (let j = 0; j < n; j++) {
      if (!Number.isFinite(D[i]![j]!)) D[i]![j] = 1;
    }
  }

  // Double centering of squared distances.
  const B = Array.from({ length: n }, () => Array.from({ length: n }, () => 0));
  const rowMean = Array.from({ length: n }, () => 0);
  let grand = 0;
  for (let i = 0; i < n; i++) {
    for (let j = 0; j < n; j++) {
      const s = D[i]![j]! * D[i]![j]!;
      rowMean[i]! += s;
      grand += s;
    }
  }
  for (let i = 0; i < n; i++) rowMean[i]! /= n;
  grand /= n * n;
  for (let i = 0; i < n; i++) {
    for (let j = 0; j < n; j++) {
      const s = D[i]![j]! * D[i]![j]!;
      B[i]![j] = -0.5 * (s - rowMean[i]! - rowMean[j]! + grand);
    }
  }

  // Power iteration for top-2 eigenvectors of B (symmetric).
  const eigs: { value: number; vec: number[] }[] = [];
  const used = Array.from({ length: n }, () => Array.from({ length: n }, () => 0));
  for (let e = 0; e < dim; e++) {
    let v = Array.from({ length: n }, (_, i) => Math.sin((i + 1) * (e + 1.7)));
    normalize(v);
    let value = 0;
    for (let iter = 0; iter < 64; iter++) {
      const Av = mul(B, v);
      // Deflate previous eigenvectors
      for (const prev of eigs) {
        const proj = dot(Av, prev.vec);
        for (let i = 0; i < n; i++) Av[i]! -= proj * prev.vec[i]!;
      }
      value = dot(v, Av);
      normalize(Av);
      v = Av;
    }
    eigs.push({ value, vec: v });
    void used;
  }

  return Array.from({ length: n }, (_, i) => ({
    x: Math.sqrt(Math.max(0, eigs[0]?.value ?? 0)) * (eigs[0]?.vec[i] ?? 0),
    y:
      dim > 1
        ? Math.sqrt(Math.max(0, eigs[1]?.value ?? 0)) * (eigs[1]?.vec[i] ?? 0)
        : 0,
  }));
}

function mul(A: number[][], v: number[]): number[] {
  const n = v.length;
  const out = Array.from({ length: n }, () => 0);
  for (let i = 0; i < n; i++) {
    let s = 0;
    for (let j = 0; j < n; j++) s += A[i]![j]! * v[j]!;
    out[i] = s;
  }
  return out;
}

function dot(a: number[], b: number[]): number {
  let s = 0;
  for (let i = 0; i < a.length; i++) s += a[i]! * b[i]!;
  return s;
}

function normalize(v: number[]): void {
  const n = Math.sqrt(dot(v, v)) || 1;
  for (let i = 0; i < v.length; i++) v[i]! /= n;
}
