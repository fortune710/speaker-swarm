/** Deterministic network + device simulation for live-stream tests. Not exported. */
import { encodePcmPayload } from "./codec";
import type { FramePacket } from "./FramePacket";
import type { LiveJitterBuffer, PullResult } from "./LiveJitterBuffer";

export const SR = 48_000;
export const FRAME_MS = 20;
export const N = 960; // samples per channel per frame
export const CH = 2;

export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Continuous 200 Hz tone indexed by absolute host sample index. */
export function toneSample(n: number): number {
  return 0.5 * Math.sin((2 * Math.PI * 200 * n) / SR);
}

export interface MakeOpts {
  seqBase?: number;
  silence?: boolean;
  /** Added to captureHostMs only (simulates a host clock step). */
  clockStepMs?: number;
}

export function makePacket(k: number, t0: number, o: MakeOpts = {}): FramePacket {
  const seq = ((o.seqBase ?? 0) + k) >>> 0;
  const base = {
    seq,
    captureHostMs: t0 + k * FRAME_MS + (o.clockStepMs ?? 0),
    sampleIndex: k * N,
  };
  if (o.silence) return { ...base, silence: true, payload: new Uint8Array(0) };
  const s = new Float32Array(N * CH);
  for (let i = 0; i < N; i++) {
    const v = toneSample(k * N + i);
    s[i * CH] = v;
    s[i * CH + 1] = v;
  }
  return { ...base, silence: false, payload: encodePcmPayload(s) };
}

export function makeStream(
  count: number,
  t0: number,
  per?: (k: number) => MakeOpts,
): FramePacket[] {
  return Array.from({ length: count }, (_, k) => makePacket(k, t0, per?.(k)));
}

export interface Arrival {
  packet: FramePacket;
  arrivalMs: number;
}

export interface NetOpts {
  baseMs: number;
  /** ± uniform jitter. */
  jitterMs?: number;
  lossRate?: number;
  /** Frames with index in [from, to) are dropped. */
  dropRanges?: [number, number][];
  dupRate?: number;
  /** Per-index extra delay (spikes). */
  extraDelay?: (k: number) => number;
}

export function simulateNetwork(
  packets: FramePacket[],
  o: NetOpts,
  rng: () => number,
): Arrival[] {
  const out: Arrival[] = [];
  packets.forEach((p, k) => {
    if (o.dropRanges?.some(([a, b]) => k >= a && k < b)) return;
    if (o.lossRate && rng() < o.lossRate) return;
    const j = o.jitterMs ? (rng() * 2 - 1) * o.jitterMs : 0;
    const arrivalMs = p.captureHostMs + o.baseMs + j + (o.extraDelay?.(k) ?? 0);
    out.push({ packet: p, arrivalMs });
    if (o.dupRate && rng() < o.dupRate) {
      out.push({ packet: p, arrivalMs: arrivalMs + rng() * 10 });
    }
  });
  return out.sort((a, b) => a.arrivalMs - b.arrivalMs);
}

export interface PullLog {
  t: number;
  res: PullResult;
  errorMs: number;
}

const NO_SAMPLES = new Float32Array(0);

export interface RunOpts {
  startMs: number;
  endMs: number;
  /** Device clock error vs host clock (parts per million). */
  ppm?: number;
  /** [from,to) host ms during which the node is suspended (no push, no pull). */
  suspend?: [number, number];
  onTick?: (t: number, buf: LiveJitterBuffer) => void;
  /** Keep each pull's samples in the log (default true). Aggregate-only runs pass false. */
  retainSamples?: boolean;
}

export function runNode(
  buf: LiveJitterBuffer,
  arrivals: Arrival[],
  o: RunOpts,
): PullLog[] {
  const log: PullLog[] = [];
  const step = FRAME_MS / (1 + (o.ppm ?? 0) * 1e-6);
  let i = 0;
  for (let t = o.startMs; t < o.endMs; t += step) {
    if (o.suspend && t >= o.suspend[0] && t < o.suspend[1]) continue;
    while (i < arrivals.length && arrivals[i]!.arrivalMs <= t) {
      const a = arrivals[i++]!;
      const eff =
        o.suspend && a.arrivalMs >= o.suspend[0] && a.arrivalMs < o.suspend[1]
          ? o.suspend[1]
          : a.arrivalMs;
      buf.push(a.packet, eff);
    }
    o.onTick?.(t, buf);
    const res = buf.pull(t);
    log.push({
      t,
      res: o.retainSamples === false ? { ...res, samples: NO_SAMPLES } : res,
      errorMs: buf.stats().playheadErrorMs,
    });
  }
  return log;
}

/** Largest sample-to-sample jump of channel 0 across consecutive pulled frames. */
export function maxStep(log: PullLog[]): number {
  let prev: number | null = null;
  let max = 0;
  for (const { res } of log) {
    for (let i = 0; i < res.samples.length; i += CH) {
      const v = res.samples[i]!;
      if (prev !== null) max = Math.max(max, Math.abs(v - prev));
      prev = v;
    }
  }
  return max;
}

/** Expected channel-0 sample for an audio result, from its reported position. */
export function expectedAt(positionMs: number, t0: number, i: number): number {
  return toneSample(Math.round(((positionMs - t0) * SR) / 1000) + i);
}
