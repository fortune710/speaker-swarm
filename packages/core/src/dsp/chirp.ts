import type { ChirpSpec } from "../protocol/schemas";

function tukeyWindow(n: number, fadeSamples: number): Float32Array {
  const w = new Float32Array(n);
  const fade = Math.min(fadeSamples, Math.floor(n / 2));
  for (let i = 0; i < n; i++) {
    if (i < fade) {
      w[i] = 0.5 * (1 - Math.cos((Math.PI * i) / fade));
    } else if (i >= n - fade) {
      w[i] = 0.5 * (1 - Math.cos((Math.PI * (n - 1 - i)) / fade));
    } else {
      w[i] = 1;
    }
  }
  return w;
}

/** Deterministic log sine sweep 2–10 kHz (or chirpSpec.f0–f1). */
export function renderLogSweep(
  spec: Pick<ChirpSpec, "f0" | "f1" | "durationMs" | "fadeMs" | "amplitude">,
  sampleRate: number,
): Float32Array {
  const n = Math.max(1, Math.round((spec.durationMs / 1000) * sampleRate));
  const out = new Float32Array(n);
  const t1 = n / sampleRate;
  const k = Math.log(spec.f1 / spec.f0);
  const fadeSamples = Math.round((spec.fadeMs / 1000) * sampleRate);
  const win = tukeyWindow(n, fadeSamples);

  for (let i = 0; i < n; i++) {
    const t = i / sampleRate;
    // Phase of exponential chirp: 2π f0 T / ln(f1/f0) * (exp(t/T * ln(f1/f0)) - 1)
    const phase =
      ((2 * Math.PI * spec.f0 * t1) / k) * (Math.exp((t / t1) * k) - 1);
    out[i] = Math.sin(phase) * spec.amplitude * win[i]!;
  }
  return out;
}

function golayPair(order: number): [number[], number[]] {
  let a = [1];
  let b = [1];
  for (let i = 0; i < order; i++) {
    const aNext = [...a, ...b];
    const bNext = [...a, ...b.map((x) => -x)];
    a = aNext;
    b = bNext;
  }
  return [a, b];
}

/** Golay complementary bipolar sequence expanded to samples. */
export function renderGolay(
  spec: Pick<ChirpSpec, "amplitude" | "golayOrder" | "fadeMs">,
  sampleRate: number,
  samplesPerChip = 4,
): { a: Float32Array; b: Float32Array } {
  const order = spec.golayOrder ?? 8;
  const [ga, gb] = golayPair(order);
  const expand = (seq: number[]): Float32Array => {
    const n = seq.length * samplesPerChip;
    const out = new Float32Array(n);
    const fadeSamples = Math.round((spec.fadeMs / 1000) * sampleRate);
    const win = tukeyWindow(n, Math.min(fadeSamples, Math.floor(n / 4)));
    for (let i = 0; i < seq.length; i++) {
      for (let j = 0; j < samplesPerChip; j++) {
        const idx = i * samplesPerChip + j;
        out[idx] = seq[i]! * spec.amplitude * win[idx]!;
      }
    }
    return out;
  };
  return { a: expand(ga), b: expand(gb) };
}

export function renderChirp(spec: ChirpSpec, sampleRate: number): Float32Array {
  if (spec.kind === "golay") {
    const { a, b } = renderGolay(spec, sampleRate);
    const out = new Float32Array(a.length + b.length);
    out.set(a, 0);
    out.set(b, a.length);
    return out;
  }
  return renderLogSweep(spec, sampleRate);
}

/** Build a default Phase-1 chirp spec (~300 ms). */
export function defaultChirpSpec(): ChirpSpec {
  return {
    kind: "log_sweep",
    f0: 2000,
    f1: 10000,
    durationMs: 300,
    fadeMs: 5,
    amplitude: 0.8,
  };
}
