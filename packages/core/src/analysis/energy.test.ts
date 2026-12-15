import { describe, expect, test } from "bun:test";
import { EnergyAnalyzer } from "./energy";

const SR = 48_000;

/** Deterministic noise in -1..1. */
function rng(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return (s / 0xffffffff) * 2 - 1;
  };
}

/** A track as a function of time, rendered in 20 ms blocks the way a live stream arrives. */
function run(seconds: number, sample: (t: number, i: number) => number) {
  const a = new EnergyAnalyzer(SR);
  const block = Math.round(SR * 0.02);
  const levels: number[] = [];
  let beats = 0;
  for (let n = 0; n < (seconds * SR) / block; n++) {
    const buf = new Float32Array(block);
    for (let i = 0; i < block; i++) {
      const k = n * block + i;
      buf[i] = sample(k / SR, k);
    }
    const r = a.push(buf);
    if (r.beat) beats++;
    levels.push(r.level);
  }
  return { a, levels, beats, final: levels[levels.length - 1]! };
}

/** A kick: a short decaying 60 Hz burst every `period` seconds. */
const kick = (period: number, amp = 0.8) => (t: number) => {
  const ph = t % period;
  return ph < 0.06 ? amp * Math.sin(2 * Math.PI * 60 * ph) * Math.exp(-ph * 40) : 0;
};

describe("EnergyAnalyzer on reference tracks", () => {
  test("a steady 120 bpm kick is counted as roughly one beat per half second", () => {
    const { a, beats } = run(20, kick(0.5));
    expect(beats).toBeGreaterThanOrEqual(32);
    expect(beats).toBeLessThanOrEqual(44);
    expect(a.beatCount).toBe(beats);
  });

  test("sparse hits (one every 3 s) are each caught once", () => {
    const { beats } = run(18, kick(3));
    expect(beats).toBeGreaterThanOrEqual(5);
    expect(beats).toBeLessThanOrEqual(7);
  });

  test("a build and drop: level climbs through the build and is high on the drop", () => {
    const noise = rng(7);
    const { levels } = run(16, (t, i) => {
      if (t < 8) return noise() * (0.02 + (0.4 * t) / 8);
      return noise() * 0.6 + kick(0.5, 0.9)(t);
    });
    const at = (sec: number) => levels[Math.round(sec / 0.02)]!;
    expect(at(7.5)).toBeGreaterThan(at(1));
    expect(at(12)).toBeGreaterThan(at(1) + 0.2);
  });

  test("steady noise is not mistaken for beats", () => {
    const noise = rng(3);
    const { beats, final } = run(20, () => noise() * 0.2);
    expect(beats).toBeLessThanOrEqual(3);
    expect(final).toBeGreaterThan(0.2);
  });

  test("silence reads as zero level and no beats", () => {
    const { beats, final, a } = run(10, () => 0);
    expect(beats).toBe(0);
    expect(final).toBe(0);
    expect(a.beatCount).toBe(0);
  });

  test("the level falls back toward calm after the music stops", () => {
    const noise = rng(5);
    const { levels } = run(10, (t) => (t < 4 ? noise() * 0.5 : 0));
    const at = (sec: number) => levels[Math.round(sec / 0.02) - 1]!;
    expect(at(3.9)).toBeGreaterThan(0.5);
    expect(at(9.9)).toBeLessThan(0.1);
  });

  test("levels always stay between 0 and 1, even for clipped input", () => {
    const { levels } = run(5, (t) => (Math.sin(t * 900) > 0 ? 4 : -4));
    for (const l of levels) {
      expect(l).toBeGreaterThanOrEqual(0);
      expect(l).toBeLessThanOrEqual(1);
    }
  });

  test("works with block sizes that do not line up with the analysis window", () => {
    const a = new EnergyAnalyzer(SR);
    const noise = rng(9);
    let last = 0;
    for (let n = 0; n < 300; n++) {
      const buf = new Float32Array(137 + (n % 5));
      for (let i = 0; i < buf.length; i++) buf[i] = noise() * 0.4;
      last = a.push(buf).level;
    }
    expect(last).toBeGreaterThan(0.3);
  });

  test("CPU proxy: a minute of audio is analysed in well under 1% of a minute", () => {
    const a = new EnergyAnalyzer(SR);
    const block = new Float32Array(960).map((_, i) => Math.sin(i / 7) * 0.3);
    const t0 = performance.now();
    for (let n = 0; n < 3000; n++) a.push(block); // 3000 x 20 ms = 60 s
    const ms = performance.now() - t0;
    expect(ms).toBeLessThan(600);
  });
});
