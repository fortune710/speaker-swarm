import { describe, expect, test } from "bun:test";
import type { NodeMix } from "../spatial/types";
import { SPOTLIGHT_TIMING, applySpotlight, spotlightEnvelope } from "./spotlight";

const { rampMs, holdMs, releaseMs } = SPOTLIGHT_TIMING;
const total = rampMs + holdMs + releaseMs;
const floor = 0.25;

const base = (n = 4): NodeMix[] =>
  Array.from({ length: n }, (_, i) => ({
    nodeId: `n${i}`,
    gain: Math.sqrt(1 / n),
    pan: 0,
    delayMs: 0,
    playbackRate: 1,
  }));
const sumSq = (m: NodeMix[]) => m.reduce((s, x) => s + x.gain * x.gain, 0);
const db = (a: number, b: number) => Math.abs(20 * Math.log10(Math.max(a, 1e-9) / Math.max(b, 1e-9)));

describe("spotlightEnvelope", () => {
  test("starts at 0, reaches 1 quickly, holds, then eases back to exactly 0", () => {
    expect(spotlightEnvelope(0)).toBe(0);
    expect(spotlightEnvelope(rampMs)).toBeCloseTo(1, 6);
    expect(spotlightEnvelope(rampMs + holdMs / 2)).toBe(1);
    expect(spotlightEnvelope(total)).toBe(0);
    expect(spotlightEnvelope(total + 5000)).toBe(0);
    expect(spotlightEnvelope(-50)).toBe(0);
  });

  test("never leaves 0..1 and rises on the way in and falls on the way out", () => {
    let prev = 0;
    for (let t = 0; t <= rampMs; t += 5) {
      const e = spotlightEnvelope(t);
      expect(e).toBeGreaterThanOrEqual(prev - 1e-12);
      expect(e).toBeLessThanOrEqual(1);
      prev = e;
    }
    prev = 1;
    for (let t = rampMs + holdMs; t <= total; t += 5) {
      const e = spotlightEnvelope(t);
      expect(e).toBeLessThanOrEqual(prev + 1e-12);
      expect(e).toBeGreaterThanOrEqual(0);
      prev = e;
    }
  });

  test("the ease back never changes a speaker's level by more than 3 dB per 100 ms", () => {
    // The bound is on the gain of every speaker, so check the result of applySpotlight.
    const target = ["n1"];
    const steps: NodeMix[][] = [];
    for (let t = rampMs + holdMs; t <= total; t += 10) {
      steps.push(applySpotlight(base(), target, spotlightEnvelope(t), floor));
    }
    for (let i = 0; i + 10 < steps.length; i++) {
      for (let k = 0; k < 4; k++) {
        expect(db(steps[i]![k]!.gain, steps[i + 10]![k]!.gain)).toBeLessThanOrEqual(3 + 1e-9);
      }
    }
  });
});

describe("applySpotlight", () => {
  test("at envelope 0 nothing changes", () => {
    const b = base();
    expect(applySpotlight(b, ["n2"], 0, floor)).toEqual(b);
  });

  test("at full strength the target is loudest and everyone else rests at the floor", () => {
    const out = applySpotlight(base(), ["n2"], 1, floor);
    const target = out.find((m) => m.nodeId === "n2")!;
    for (const m of out.filter((x) => x.nodeId !== "n2")) {
      expect(m.gain).toBeCloseTo(floor, 6);
      expect(target.gain).toBeGreaterThan(m.gain * 2);
    }
  });

  test("the floor guard holds for every speaker at every moment", () => {
    for (let t = 0; t <= total; t += 10) {
      for (const targets of [["n0"], ["n1", "n2"], ["n3"]]) {
        const out = applySpotlight(base(), targets, spotlightEnvelope(t), floor);
        for (const m of out) expect(m.gain).toBeGreaterThanOrEqual(floor - 1e-9);
      }
    }
  });

  test("total power stays the same (no loudness jump)", () => {
    for (const e of [0, 0.2, 0.5, 0.8, 1]) {
      expect(sumSq(applySpotlight(base(), ["n1"], e, floor))).toBeCloseTo(1, 6);
    }
  });

  test("several targets share the spotlight equally", () => {
    const out = applySpotlight(base(5), ["n1", "n3"], 1, floor);
    expect(out[1]!.gain).toBeCloseTo(out[3]!.gain, 9);
    expect(out[1]!.gain).toBeGreaterThan(out[0]!.gain);
  });

  test("unknown targets are ignored and the mixes are not modified in place", () => {
    const b = base();
    const copy = JSON.parse(JSON.stringify(b));
    expect(applySpotlight(b, ["ghost"], 1, floor)).toEqual(b);
    applySpotlight(b, ["n1"], 1, floor);
    expect(b).toEqual(copy);
  });

  test("a band-split speaker's mid/high band follows the spotlight, its bass stays steady", () => {
    const b = base().map((m) => ({ ...m, lowGain: 0.5, highGain: m.gain }));
    const out = applySpotlight(b, ["n1"], 1, floor);
    expect(out[0]!.lowGain).toBe(0.5);
    expect(out[0]!.highGain).toBeCloseTo(out[0]!.gain, 9);
  });
});
