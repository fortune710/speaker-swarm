import { FFT, nextPow2 } from "./fft";

/**
 * Frequency-domain matched filter / cross-correlation:
 *   corr = IFFT(FFT(x) * conj(FFT(template)))
 */
export class MatchedFilter {
  private readonly fft: FFT;
  private readonly hop: number;
  private readonly tplRe: Float64Array;
  private readonly tplIm: Float64Array;
  private readonly xRe: Float64Array;
  private readonly xIm: Float64Array;
  private readonly overlap: Float64Array;
  private readonly corr: Float64Array;
  private readonly template: Float32Array;
  readonly fftSize: number;

  constructor(template: Float32Array, fftSize?: number) {
    this.template = new Float32Array(template);
    const minSize = nextPow2(template.length * 2);
    this.fftSize = fftSize ?? minSize;
    if (this.fftSize < minSize) {
      throw new Error("fftSize too small for template");
    }
    this.fft = new FFT(this.fftSize);
    this.hop = this.fftSize - template.length + 1;
    this.tplRe = new Float64Array(this.fftSize);
    this.tplIm = new Float64Array(this.fftSize);
    this.xRe = new Float64Array(this.fftSize);
    this.xIm = new Float64Array(this.fftSize);
    this.overlap = new Float64Array(Math.max(0, template.length - 1));
    this.corr = new Float64Array(this.hop);

    for (let i = 0; i < template.length; i++) {
      this.tplRe[i] = template[i]!;
    }
    this.fft.forward(this.tplRe, this.tplIm);
  }

  getHop(): number {
    return this.hop;
  }

  /** Overlap-save block process — allocation-free. */
  process(block: Float32Array): Float64Array {
    if (block.length !== this.hop) {
      throw new Error(`block length must equal hop (${this.hop})`);
    }
    const ol = this.overlap.length;
    this.xRe.fill(0);
    this.xIm.fill(0);
    for (let i = 0; i < ol; i++) this.xRe[i] = this.overlap[i]!;
    for (let i = 0; i < block.length; i++) this.xRe[ol + i] = block[i]!;
    for (let i = 0; i < ol; i++) this.overlap[i] = this.xRe[this.hop + i]!;

    this.fft.forward(this.xRe, this.xIm);
    for (let i = 0; i < this.fftSize; i++) {
      const ar = this.xRe[i]!;
      const ai = this.xIm[i]!;
      const br = this.tplRe[i]!;
      const bi = this.tplIm[i]!;
      this.xRe[i] = ar * br + ai * bi;
      this.xIm[i] = ai * br - ar * bi;
    }
    this.fft.inverse(this.xRe, this.xIm);
    // Valid linear lags are indices 0..hop-1 of the IFFT output for this
    // conjugate-spectrum correlation (not the circularly wrapped tail).
    for (let i = 0; i < this.hop; i++) this.corr[i] = this.xRe[i]!;
    return this.corr;
  }

  /** Full-signal cross-correlation; peak index ≈ delay samples. */
  correlateFull(signal: Float32Array): Float64Array {
    const n = nextPow2(signal.length + this.template.length);
    const fft = new FFT(n);
    const xr = new Float64Array(n);
    const xi = new Float64Array(n);
    const tr = new Float64Array(n);
    const ti = new Float64Array(n);
    for (let i = 0; i < signal.length; i++) xr[i] = signal[i]!;
    for (let i = 0; i < this.template.length; i++) tr[i] = this.template[i]!;
    fft.forward(xr, xi);
    fft.forward(tr, ti);
    for (let i = 0; i < n; i++) {
      const ar = xr[i]!;
      const ai = xi[i]!;
      const br = tr[i]!;
      const bi = ti[i]!;
      xr[i] = ar * br + ai * bi;
      xi[i] = ai * br - ar * bi;
    }
    fft.inverse(xr, xi);
    const out = new Float64Array(signal.length);
    for (let i = 0; i < signal.length; i++) out[i] = xr[i]!;
    return out;
  }

  reset(): void {
    this.overlap.fill(0);
  }
}

export function correlateGolay(
  signal: Float32Array,
  a: Float32Array,
  b: Float32Array,
): Float64Array {
  const fa = new MatchedFilter(a);
  const fb = new MatchedFilter(b);
  const ca = fa.correlateFull(signal);
  const cb = fb.correlateFull(signal);
  const n = Math.min(ca.length, cb.length);
  const out = new Float64Array(n);
  for (let i = 0; i < n; i++) out[i] = ca[i]! + cb[i]!;
  return out;
}
