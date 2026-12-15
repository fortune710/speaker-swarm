/**
 * Linkwitz-Riley 4th-order (LR4) crossover: two cascaded Butterworth 2nd-order sections per band.
 * The low and high bands are each 6 dB down at the split and sum to an all-pass, so splitting a
 * signal and adding the bands back leaves no hole at the split frequency (Smart Zone Split).
 *
 * Pure math, shared by the web audio graph, the server tests and (via fixtures) the Rust port.
 */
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

const BUTTERWORTH_Q = Math.SQRT1_2;

/** Coefficients are normalised by a0 (y[n] = b0x[n] + b1x[n-1] + b2x[n-2] - a1y[n-1] - a2y[n-2]). */
function section(kind: "low" | "high", fc: number, fs: number): Biquad {
  if (!(fs > 0) || !(fc > 0) || fc >= fs / 2) {
    throw new RangeError(`crossover frequency ${fc} Hz must be in (0, ${fs / 2}) Hz`);
  }
  const w0 = (2 * Math.PI * fc) / fs;
  const cos = Math.cos(w0);
  const alpha = Math.sin(w0) / (2 * BUTTERWORTH_Q);
  const a0 = 1 + alpha;
  const edge = kind === "low" ? 1 - cos : 1 + cos;
  return {
    b0: edge / 2 / a0,
    b1: (kind === "low" ? edge : -edge) / a0,
    b2: edge / 2 / a0,
    a1: (-2 * cos) / a0,
    a2: (1 - alpha) / a0,
  };
}

export function lr4Coefficients(fc: number, fs: number): Lr4Crossover {
  const low = section("low", fc, fs);
  const high = section("high", fc, fs);
  return { low: [low, { ...low }], high: [high, { ...high }] };
}

type Complex = { re: number; im: number };

const mul = (a: Complex, b: Complex): Complex => ({
  re: a.re * b.re - a.im * b.im,
  im: a.re * b.im + a.im * b.re,
});
const div = (a: Complex, b: Complex): Complex => {
  const d = b.re * b.re + b.im * b.im;
  return { re: (a.re * b.re + a.im * b.im) / d, im: (a.im * b.re - a.re * b.im) / d };
};

function sectionResponse(s: Biquad, freq: number, fs: number): Complex {
  const w = (2 * Math.PI * freq) / fs;
  const z1 = { re: Math.cos(w), im: -Math.sin(w) }; // z^-1
  const z2 = { re: Math.cos(2 * w), im: -Math.sin(2 * w) }; // z^-2
  const num = {
    re: s.b0 + s.b1 * z1.re + s.b2 * z2.re,
    im: s.b1 * z1.im + s.b2 * z2.im,
  };
  const den = {
    re: 1 + s.a1 * z1.re + s.a2 * z2.re,
    im: s.a1 * z1.im + s.a2 * z2.im,
  };
  return div(num, den);
}

function bandResponse(band: [Biquad, Biquad], freq: number, fs: number): Complex {
  return mul(sectionResponse(band[0], freq, fs), sectionResponse(band[1], freq, fs));
}

const toDb = (c: Complex): number => 20 * Math.log10(Math.max(1e-12, Math.hypot(c.re, c.im)));

export function lowResponseDb(fc: number, fs: number, freq: number): number {
  return toDb(bandResponse(lr4Coefficients(fc, fs).low, freq, fs));
}

export function highResponseDb(fc: number, fs: number, freq: number): number {
  return toDb(bandResponse(lr4Coefficients(fc, fs).high, freq, fs));
}

/** Level of low + high added back together (complex sum, so phase is accounted for). */
export function summedResponseDb(fc: number, fs: number, freq: number): number {
  const { low, high } = lr4Coefficients(fc, fs);
  const l = bandResponse(low, freq, fs);
  const h = bandResponse(high, freq, fs);
  return toDb({ re: l.re + h.re, im: l.im + h.im });
}
