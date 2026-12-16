import { describe, expect, test } from "bun:test";
import { DeviceMixer } from "./DeviceMixer";

type Call = [string, ...number[]];

class FakeParam {
  value = 1;
  calls: Call[] = [];
  cancelScheduledValues(t: number) {
    this.calls.push(["cancel", t]);
  }
  setValueAtTime(v: number, t: number) {
    this.value = v;
    this.calls.push(["set", v, t]);
  }
  linearRampToValueAtTime(v: number, t: number) {
    this.value = v;
    this.calls.push(["ramp", v, t]);
  }
}

class FakeNode {
  out = new Set<FakeNode>();
  connect(n: FakeNode) {
    this.out.add(n);
    return n;
  }
  disconnect(n?: FakeNode) {
    if (n) this.out.delete(n);
    else this.out.clear();
  }
}
class FakeGain extends FakeNode {
  gain = new FakeParam();
}
class FakeBiquad extends FakeNode {
  type = "";
  frequency = new FakeParam();
  Q = new FakeParam();
}

function setup() {
  const made: { gains: FakeGain[]; filters: FakeBiquad[] } = { gains: [], filters: [] };
  const ctx = {
    currentTime: 1,
    createGain: () => {
      const g = new FakeGain();
      made.gains.push(g);
      return g;
    },
    createBiquadFilter: () => {
      const f = new FakeBiquad();
      made.filters.push(f);
      return f;
    },
  };
  const mixer = new DeviceMixer(ctx as unknown as BaseAudioContext, 160);
  const input = mixer.input as unknown as FakeNode;
  const output = mixer.output as unknown as FakeNode;
  return { mixer, ctx, made, input, output };
}

/** Is there a signal path from `from` to `to` through connected nodes? */
function reaches(from: FakeNode, to: FakeNode, seen = new Set<FakeNode>()): boolean {
  if (from === to) return true;
  if (seen.has(from)) return false;
  seen.add(from);
  return [...from.out].some((n) => reaches(n, to, seen));
}

describe("DeviceMixer", () => {
  test("starts as a straight wire at unity gain (no filters in the path)", () => {
    const { mixer, made, input, output } = setup();
    expect(reaches(input, output)).toBe(true);
    expect(made.filters.length).toBe(0);
    expect(mixer.splitActive).toBe(false);
    expect((mixer.output as unknown as FakeGain).gain.value).toBe(1);
  });

  test("the gate ramps quickly instead of clicking", () => {
    const { mixer, ctx, output } = setup();
    mixer.setGate(0);
    const g = (output as unknown as FakeGain).gain;
    const ramp = g.calls.find((c) => c[0] === "ramp");
    expect(ramp?.[1]).toBe(0);
    // Done within 50 ms, but not an instant jump.
    expect(ramp![2]!).toBeGreaterThan(ctx.currentTime);
    expect(ramp![2]!).toBeLessThanOrEqual(ctx.currentTime + 0.05);
    expect(g.calls.some((c) => c[0] === "cancel")).toBe(true);
  });

  test("band gains engage a 4th-order split at the crossover frequency", () => {
    const { mixer, made, input, output } = setup();
    mixer.setBands(0, 1);
    expect(mixer.splitActive).toBe(true);
    const lows = made.filters.filter((f) => f.type === "lowpass");
    const highs = made.filters.filter((f) => f.type === "highpass");
    expect(lows.length).toBe(2);
    expect(highs.length).toBe(2);
    for (const f of [...lows, ...highs]) {
      expect(f.frequency.value).toBe(160);
      // Web Audio reads lowpass/highpass Q in dB: 1/sqrt(2) linear is -3.0103 dB (Butterworth).
      expect(f.Q.value).toBeCloseTo(-3.0103, 3);
    }
    expect(reaches(input, output)).toBe(true);
    // Both bands are in the path, so a signal cannot bypass the filters.
    const direct = [...input.out].some((n) => n === output);
    expect(direct).toBe(false);
  });

  test("band gain values reach the two band gains", () => {
    const { mixer, made } = setup();
    mixer.setBands(0.25, 0.75);
    const values = made.gains.map((g) => g.gain.value);
    expect(values).toContain(0.25);
    expect(values).toContain(0.75);
  });

  test("clearing the bands (or equal unity bands) returns to the straight wire", () => {
    const { mixer, input, output } = setup();
    mixer.setBands(0, 1);
    mixer.setBands(undefined, undefined);
    expect(mixer.splitActive).toBe(false);
    expect([...input.out].some((n) => n === output)).toBe(true);
    mixer.setBands(0, 1);
    mixer.setBands(1, 1);
    expect(mixer.splitActive).toBe(false);
  });

  test("changing the crossover frequency retunes every filter", () => {
    const { mixer, made } = setup();
    mixer.setBands(0, 1);
    mixer.setSplitFrequency(200);
    for (const f of made.filters) expect(f.frequency.value).toBe(200);
  });

  test("repeated band updates do not pile up nodes", () => {
    const { mixer, made } = setup();
    mixer.setBands(0, 1);
    const n = made.filters.length + made.gains.length;
    for (let i = 0; i < 20; i++) mixer.setBands(i % 2, 1);
    expect(made.filters.length + made.gains.length).toBe(n);
  });
});
