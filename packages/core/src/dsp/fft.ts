/**
 * In-place radix-2 FFT with precomputed twiddles.
 * Allocation-free after construction — operates on provided buffers.
 */
export class FFT {
  readonly size: number;
  private readonly cos: Float64Array;
  private readonly sin: Float64Array;
  private readonly bitRev: Uint32Array;

  constructor(size: number) {
    if (size < 2 || (size & (size - 1)) !== 0) {
      throw new Error("FFT size must be power of two");
    }
    this.size = size;
    this.cos = new Float64Array(size / 2);
    this.sin = new Float64Array(size / 2);
    this.bitRev = new Uint32Array(size);
    for (let i = 0; i < size / 2; i++) {
      const angle = (-2 * Math.PI * i) / size;
      this.cos[i] = Math.cos(angle);
      this.sin[i] = Math.sin(angle);
    }
    let j = 0;
    for (let i = 0; i < size; i++) {
      this.bitRev[i] = j;
      let bit = size >> 1;
      while (j & bit) {
        j ^= bit;
        bit >>= 1;
      }
      j ^= bit;
    }
  }

  /** In-place FFT on interleaved complex: re[i]=buf[2i], im[i]=buf[2i+1] OR separate. */
  forward(re: Float64Array, im: Float64Array): void {
    this.transform(re, im, false);
  }

  inverse(re: Float64Array, im: Float64Array): void {
    this.transform(re, im, true);
    const n = this.size;
    for (let i = 0; i < n; i++) {
      re[i]! /= n;
      im[i]! /= n;
    }
  }

  private transform(re: Float64Array, im: Float64Array, inverse: boolean): void {
    const n = this.size;
    for (let i = 0; i < n; i++) {
      const j = this.bitRev[i]!;
      if (j > i) {
        let tmp = re[i]!;
        re[i] = re[j]!;
        re[j] = tmp;
        tmp = im[i]!;
        im[i] = im[j]!;
        im[j] = tmp;
      }
    }

    for (let len = 2; len <= n; len <<= 1) {
      const half = len >> 1;
      const tableStep = n / len;
      for (let i = 0; i < n; i += len) {
        for (let j = 0; j < half; j++) {
          const tIdx = j * tableStep;
          const cos = this.cos[tIdx]!;
          const sin = inverse ? -this.sin[tIdx]! : this.sin[tIdx]!;
          const ur = re[i + j]!;
          const ui = im[i + j]!;
          const vr = re[i + j + half]!;
          const vi = im[i + j + half]!;
          const tr = vr * cos - vi * sin;
          const ti = vr * sin + vi * cos;
          re[i + j] = ur + tr;
          im[i + j] = ui + ti;
          re[i + j + half] = ur - tr;
          im[i + j + half] = ui - ti;
        }
      }
    }
  }
}

/** Next power of two >= n */
export function nextPow2(n: number): number {
  let p = 1;
  while (p < n) p <<= 1;
  return p;
}
