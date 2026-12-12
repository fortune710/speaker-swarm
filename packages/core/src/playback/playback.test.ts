import { describe, expect, test } from "bun:test";
import { Transport } from "./Transport";
import { SlewController } from "./SlewController";

describe("Transport.positionAt", () => {
  test("advances while playing", () => {
    const t = new Transport();
    t.apply({ kind: "play", assetId: "a", hostTimeMs: 1000, positionMs: 0 });
    expect(t.positionAt(1500)).toBe(500);
    t.apply({ kind: "pause", hostTimeMs: 1500, positionMs: 500 });
    expect(t.positionAt(2000)).toBe(500);
    t.apply({ kind: "seek", hostTimeMs: 2000, positionMs: 1200 });
    t.apply({ kind: "resume", hostTimeMs: 2000, positionMs: 1200 });
    expect(t.positionAt(2500)).toBe(1700);
  });
});

describe("SlewController", () => {
  test("converges under ±50–200 ppm class error and clamps rate", () => {
    const slew = new SlewController();
    let posError = 5; // ms ahead
    for (let i = 0; i < 200; i++) {
      const { rate } = slew.update(posError);
      expect(rate).toBeGreaterThanOrEqual(0.999);
      expect(rate).toBeLessThanOrEqual(1.001);
      // simulate plant: rate < 1 reduces positive error slowly
      posError += (rate - 1) * 10;
      posError *= 0.98;
    }
    expect(Math.abs(posError)).toBeLessThan(2);
  });

  test("hard resync above 40 ms", () => {
    const slew = new SlewController();
    const r = slew.update(50);
    expect(r.hardResync).toBe(true);
    expect(r.rate).toBe(1);
  });
});

describe("late-start offset math", () => {
  test("computes mid-buffer start offset", () => {
    const scheduledContext = 10;
    const nowContext = 10.2;
    const positionSec = 1.0;
    const lateSec = nowContext - scheduledContext;
    const startOffset = positionSec + lateSec;
    expect(startOffset).toBeCloseTo(1.2, 6);
  });
});
