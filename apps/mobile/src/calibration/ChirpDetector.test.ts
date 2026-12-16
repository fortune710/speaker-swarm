/// <reference types="bun" />
import { describe, expect, test } from "bun:test";
import { defaultChirpSpec, renderChirp } from "@swarm/core";

import { ChirpDetector } from "./ChirpDetector";

const SR = 48_000;
const spec = defaultChirpSpec();

/** Deterministic noise so the suite is repeatable. */
function noise(n: number, amp: number, seed = 1): Float32Array {
  let s = seed;
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    s = (s * 1664525 + 1013904223) >>> 0;
    out[i] = ((s / 0xffffffff) * 2 - 1) * amp;
  }
  return out;
}

/** A capture that starts at `startHostMs` with chirps arriving `delayMs` after each slot time. */
function capture(opts: {
  startHostMs: number;
  lengthMs: number;
  arrivals: { slotHostMs: number; delayMs: number; gain?: number }[];
}): Float32Array {
  const buf = noise(Math.round((opts.lengthMs / 1000) * SR), 0.005);
  const chirp = renderChirp(spec, SR);
  for (const a of opts.arrivals) {
    const at = Math.round(((a.slotHostMs + a.delayMs - opts.startHostMs) / 1000) * SR);
    for (let i = 0; i < chirp.length && at + i < buf.length; i++) buf[at + i]! += chirp[i]! * (a.gain ?? 0.5);
  }
  return buf;
}

function feed(det: ChirpDetector, audio: Float32Array, startHostMs: number, block = 4800) {
  const out = [];
  for (let i = 0; i < audio.length; i += block) {
    out.push(...det.push(audio.subarray(i, i + block), startHostMs + (i / SR) * 1000));
  }
  return out;
}

describe("ChirpDetector", () => {
  const slot = { emitterNodeId: "n1", rep: 0, hostTimeMs: 1500 };

  test("finds the arrival time of a chirp to sub-millisecond accuracy", () => {
    const audio = capture({ startHostMs: 1000, lengthMs: 1500, arrivals: [{ slotHostMs: 1500, delayMs: 12 }] });
    const det = new ChirpDetector({ sampleRate: SR, chirpSpec: spec, slots: [slot] });
    const result = [...feed(det, audio, 1000), ...det.flush()];
    expect(result).toHaveLength(1);
    const m = result[0]!;
    expect(m.emitterNodeId).toBe("n1");
    expect(m.rep).toBe(0);
    expect(Math.abs(m.toaHostMs - 1512)).toBeLessThan(0.5);
    expect(Math.abs((m.tdoaMs ?? 0) - 12)).toBeLessThan(0.5);
    expect(m.confidence).toBeGreaterThanOrEqual(0.35);
    expect(Number.isFinite(m.levelDb)).toBe(true);
  });

  test("a slot with only noise yields no measurement (rejected, not guessed)", () => {
    const audio = capture({ startHostMs: 1000, lengthMs: 1500, arrivals: [] });
    const det = new ChirpDetector({ sampleRate: SR, chirpSpec: spec, slots: [slot] });
    expect([...feed(det, audio, 1000), ...det.flush()]).toEqual([]);
  });

  test("measures several emitters and reps independently, in slot order", () => {
    const slots = [
      { emitterNodeId: "a", rep: 0, hostTimeMs: 1500 },
      { emitterNodeId: "b", rep: 0, hostTimeMs: 1950 },
      { emitterNodeId: "a", rep: 1, hostTimeMs: 2400 },
    ];
    const audio = capture({
      startHostMs: 1000,
      lengthMs: 2200,
      arrivals: [
        { slotHostMs: 1500, delayMs: 5 },
        { slotHostMs: 1950, delayMs: 20 },
        { slotHostMs: 2400, delayMs: 5.5 },
      ],
    });
    const det = new ChirpDetector({ sampleRate: SR, chirpSpec: spec, slots });
    const result = [...feed(det, audio, 1000), ...det.flush()];
    expect(result.map((m) => [m.emitterNodeId, m.rep])).toEqual([
      ["a", 0],
      ["b", 0],
      ["a", 1],
    ]);
    expect(Math.abs(result[1]!.tdoaMs! - 20)).toBeLessThan(0.5);
  });

  test("a louder arrival reports a higher level than a quieter one", () => {
    const slots = [
      { emitterNodeId: "loud", rep: 0, hostTimeMs: 1500 },
      { emitterNodeId: "quiet", rep: 0, hostTimeMs: 1950 },
    ];
    const audio = capture({
      startHostMs: 1000,
      lengthMs: 1900,
      arrivals: [
        { slotHostMs: 1500, delayMs: 8, gain: 0.8 },
        { slotHostMs: 1950, delayMs: 8, gain: 0.2 },
      ],
    });
    const det = new ChirpDetector({ sampleRate: SR, chirpSpec: spec, slots });
    const [loud, quiet] = [...feed(det, audio, 1000), ...det.flush()];
    expect(loud!.levelDb!).toBeGreaterThan(quiet!.levelDb!);
  });

  test("output holds scalars only, never samples", () => {
    const audio = capture({ startHostMs: 1000, lengthMs: 1500, arrivals: [{ slotHostMs: 1500, delayMs: 3 }] });
    const det = new ChirpDetector({ sampleRate: SR, chirpSpec: spec, slots: [slot] });
    for (const m of [...feed(det, audio, 1000), ...det.flush()]) {
      for (const v of Object.values(m)) expect(ArrayBuffer.isView(v) || Array.isArray(v)).toBe(false);
    }
  });

  test("memory stays bounded: a long capture does not retain samples outside slot windows", () => {
    const det = new ChirpDetector({ sampleRate: SR, chirpSpec: spec, slots: [slot] });
    feed(det, noise(SR * 20, 0.005), 1000);
    expect(det.bufferedSamples()).toBeLessThan(SR * 2);
  });
});
