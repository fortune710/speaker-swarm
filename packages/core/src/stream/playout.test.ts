import { describe, expect, test } from "bun:test";
import { LiveJitterBuffer, LivePlayoutCore } from "./index";
import { SR, makeStream, mulberry32, simulateNetwork, toneSample } from "./testing";

const T0 = 10_000;
const D = 250;
const Q = 128;

function run(opts: { frames: number; net?: Parameters<typeof simulateNetwork>[1]; ppm?: number; seconds: number; core?: LivePlayoutCore }) {
  const buf = new LiveJitterBuffer();
  const core = opts.core ?? new LivePlayoutCore(buf);
  const arrivals = simulateNetwork(makeStream(opts.frames, T0), opts.net ?? { baseMs: 40 }, mulberry32(3));
  let ai = 0;
  const out: { hostMs: number; l: Float32Array; r: Float32Array }[] = [];
  const step = (Q * 1000) / SR / (1 + (opts.ppm ?? 0) * 1e-6);
  for (let t = T0; t < T0 + opts.seconds * 1000; t += step) {
    while (ai < arrivals.length && arrivals[ai]!.arrivalMs <= t) {
      const a = arrivals[ai++]!;
      core.push(a.packet, a.arrivalMs);
    }
    const l = new Float32Array(Q);
    const r = new Float32Array(Q);
    core.render([l, r], t);
    out.push({ hostMs: t, l, r });
  }
  return { out, buf, core };
}

describe("LivePlayoutCore (128-sample render quanta)", () => {
  test("is silent before the stream arrives and never outputs NaN", () => {
    const { out } = run({ frames: 0, seconds: 0.5 });
    expect(out.every((q) => q.l.every((v) => v === 0) && q.r.every((v) => v === 0))).toBe(true);
  });

  test("plays the exact tone on the shared timeline across frame/quantum boundaries", () => {
    const { out, buf } = run({ frames: 300, seconds: 5 });
    expect(buf.state).toBe("playing");
    let checked = 0;
    for (const q of out) {
      if (q.hostMs < T0 + 800 || q.hostMs > T0 + 5500) continue;
      for (const i of [0, 37, 127]) {
        const t = q.hostMs + (i * 1000) / SR;
        const idx = Math.round(((t - D - T0) * SR) / 1000);
        expect(Math.abs(q.l[i]! - toneSample(idx))).toBeLessThan(0.02);
        expect(q.l[i]).toBe(q.r[i]!);
        checked++;
      }
    }
    expect(checked).toBeGreaterThan(100);
  });

  test("no clicks: sample-to-sample steps stay tone-sized through frame seams", () => {
    const { out } = run({ frames: 300, seconds: 5 });
    let prev: number | null = null;
    let max = 0;
    for (const q of out.filter((x) => x.hostMs > T0 + 800 && x.hostMs < T0 + 5500)) {
      for (const v of q.l) {
        if (prev !== null) max = Math.max(max, Math.abs(v - prev));
        prev = v;
      }
    }
    expect(max).toBeLessThan(0.03);
  });

  test("an outage mid-stream fades to silence and rejoins on the timeline", () => {
    const { out, buf } = run({
      frames: 400,
      seconds: 8, // stop before the finite stream runs dry (end of stream is not an outage)
      net: { baseMs: 40, dropRanges: [[100, 160]] },
    });
    expect(buf.stats().rebuffers).toBe(1);
    const gap = out.filter((q) => q.hostMs > T0 + 100 * 20 + D + 100 && q.hostMs < T0 + 160 * 20 + D - 100);
    expect(gap.length).toBeGreaterThan(20);
    expect(gap.every((q) => q.l.every((v) => v === 0))).toBe(true);
    const after = out.filter((q) => q.hostMs > T0 + 160 * 20 + D + 200 && q.hostMs < T0 + 8000);
    const q = after[5]!;
    const idx = Math.round(((q.hostMs - D - T0) * SR) / 1000);
    expect(Math.abs(q.l[0]! - toneSample(idx))).toBeLessThan(0.02);
  });

  test("reset discards the partially consumed frame instead of playing the old stream out", () => {
    const { buf, core, t } = (() => {
      const r = run({ frames: 300, seconds: 2 });
      return { buf: r.buf, core: r.core, t: T0 + 2000 };
    })();
    buf.reset();
    core.reset();
    const l = new Float32Array(Q);
    const r = new Float32Array(Q);
    core.render([l, r], t);
    expect(l.every((v) => v === 0) && r.every((v) => v === 0)).toBe(true);
  });

  test("tolerates other quantum sizes and a mono output", () => {
    const buf = new LiveJitterBuffer();
    const core = new LivePlayoutCore(buf, { channels: 2 });
    const arrivals = simulateNetwork(makeStream(100, T0), { baseMs: 40 }, mulberry32(1));
    let ai = 0;
    for (let t = T0; t < T0 + 2000; t += (480 * 1000) / SR) {
      while (ai < arrivals.length && arrivals[ai]!.arrivalMs <= t) core.push(arrivals[ai]!.packet, arrivals[ai++]!.arrivalMs);
      const l = new Float32Array(480);
      const r = new Float32Array(480);
      core.render([l, r], t);
      expect(l.every(Number.isFinite)).toBe(true);
    }
    expect(buf.state).toBe("playing");
    const one = new Float32Array(128);
    core.render([one], T0 + 2000);
    expect(one.every(Number.isFinite)).toBe(true);
  });
});

describe("LivePlayoutCore resampling to a non-48 kHz AudioContext", () => {
  for (const outRate of [44_100, 96_000, 32_000]) {
    test(`plays the same timeline at ${outRate} Hz without clicks`, () => {
      const buf = new LiveJitterBuffer();
      const core = new LivePlayoutCore(buf, { outputSampleRate: outRate });
      const arrivals = simulateNetwork(makeStream(300, T0), { baseMs: 40 }, mulberry32(3));
      let ai = 0;
      let prev: number | null = null;
      let maxStep = 0;
      let checked = 0;
      const stepMs = (Q * 1000) / outRate;
      for (let t = T0; t < T0 + 5000; t += stepMs) {
        while (ai < arrivals.length && arrivals[ai]!.arrivalMs <= t) core.push(arrivals[ai]!.packet, arrivals[ai++]!.arrivalMs);
        const l = new Float32Array(Q);
        const r = new Float32Array(Q);
        core.render([l, r], t);
        if (t < T0 + 800) continue;
        for (const i of [0, 64, 127]) {
          const idx = ((t + (i * 1000) / outRate - D - T0) * SR) / 1000;
          const want = toneSample(Math.round(idx)); // 200 Hz: 1 sample of rounding is < 0.01
          expect(Math.abs(l[i]! - want)).toBeLessThan(0.03);
          checked++;
        }
        for (const v of l) {
          if (prev !== null) maxStep = Math.max(maxStep, Math.abs(v - prev));
          prev = v;
        }
      }
      expect(checked).toBeGreaterThan(100);
      expect(maxStep).toBeLessThan(0.05);
    });
  }
});
