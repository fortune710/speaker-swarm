// RED STUB: real implementation lands in the green commit.
export interface Biquad {
  b0: number;
  b1: number;
  b2: number;
  a1: number;
  a2: number;
}

export interface Lr4Crossover {
  low: [Biquad, Biquad];
  high: [Biquad, Biquad];
}

const ZERO: Biquad = { b0: 0, b1: 0, b2: 0, a1: 0, a2: 0 };

export function lr4Coefficients(_fc: number, _fs: number): Lr4Crossover {
  return { low: [ZERO, ZERO], high: [ZERO, ZERO] };
}

export function lowResponseDb(_fc: number, _fs: number, _freq: number): number {
  return Number.NaN;
}

export function highResponseDb(_fc: number, _fs: number, _freq: number): number {
  return Number.NaN;
}

export function summedResponseDb(_fc: number, _fs: number, _freq: number): number {
  return Number.NaN;
}
