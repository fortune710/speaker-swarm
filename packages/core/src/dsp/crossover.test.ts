import { describe, expect, test } from "bun:test";
import {
  highResponseDb,
  lowResponseDb,
  lr4Coefficients,
  summedResponseDb,
} from "./crossover";

const FS = 48000;

describe("Linkwitz-Riley 4th-order crossover", () => {
  test("coefficients are normalised and stable (poles inside the unit circle)", () => {
    for (const fc of [120, 160, 200]) {
      const { low, high } = lr4Coefficients(fc, FS);
      for (const s of [...low, ...high]) {
        expect(Number.isFinite(s.b0 + s.b1 + s.b2 + s.a1 + s.a2)).toBe(true);
        // Stability triangle for a 2nd-order section: |a2| < 1 and |a1| < 1 + a2.
        expect(Math.abs(s.a2)).toBeLessThan(1);
        expect(Math.abs(s.a1)).toBeLessThan(1 + s.a2);
      }
    }
  });

  test("both bands are 6 dB down at the split frequency", () => {
    for (const fc of [120, 160, 200]) {
      expect(lowResponseDb(fc, FS, fc)).toBeCloseTo(-6.02, 1);
      expect(highResponseDb(fc, FS, fc)).toBeCloseTo(-6.02, 1);
    }
  });

  test("low band passes bass and rejects treble; high band does the opposite", () => {
    expect(lowResponseDb(160, FS, 40)).toBeGreaterThan(-0.5);
    expect(lowResponseDb(160, FS, 2000)).toBeLessThan(-40);
    expect(highResponseDb(160, FS, 2000)).toBeGreaterThan(-0.5);
    expect(highResponseDb(160, FS, 40)).toBeLessThan(-40);
  });

  test("bands sum flat (no hole at the split): within ±3 dB from 20 Hz to 20 kHz", () => {
    for (const fc of [120, 160, 200]) {
      for (let f = 20; f <= 20000; f *= 1.07) {
        const db = summedResponseDb(fc, FS, f);
        expect(Math.abs(db)).toBeLessThanOrEqual(3);
      }
    }
  });

  test("the sum is in fact an all-pass (≈0 dB) at the split frequency", () => {
    expect(Math.abs(summedResponseDb(160, FS, 160))).toBeLessThan(0.1);
  });
});
