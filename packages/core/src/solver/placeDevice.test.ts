import { describe, expect, test } from "bun:test";
import { buildSingleDeviceSchedule, placeDevice } from "./placeDevice";
import type { Vec2 } from "./types";

function rng(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 0xffffffff;
  };
}
const gauss = (r: () => number) => Math.sqrt(-2 * Math.log(r() + 1e-12)) * Math.cos(2 * Math.PI * r());
const d = (a: Vec2, b: Vec2) => Math.hypot(a.x - b.x, a.y - b.y);

/** A random room: 4 anchors well spread, one new device somewhere inside. */
function room(r: () => number) {
  const w = 3 + r() * 4;
  const h = 3 + r() * 3;
  const anchors: Vec2[] = [
    { x: 0.2, y: 0.2 },
    { x: w - 0.2, y: 0.3 },
    { x: w - 0.3, y: h - 0.2 },
    { x: 0.3, y: h - 0.3 },
  ];
  const target = { x: 0.5 + r() * (w - 1), y: 0.5 + r() * (h - 1) };
  return { anchors, target, centre: { x: w / 2, y: h / 2 } };
}

describe("placeDevice", () => {
  test("simulated rooms with ranging noise: median error is within 0.5 m", () => {
    const r = rng(11);
    const errors: number[] = [];
    for (let k = 0; k < 60; k++) {
      const { anchors, target, centre } = room(r);
      const res = placeDevice(
        anchors.map((p) => ({ position: p, distanceM: d(p, target) + gauss(r) * 0.15, weight: 1 })),
        centre,
      );
      expect(res).not.toBeNull();
      errors.push(d(res!.position, target));
    }
    errors.sort((a, b) => a - b);
    expect(errors[Math.floor(errors.length / 2)]!).toBeLessThanOrEqual(0.5);
    expect(errors[Math.floor(errors.length * 0.9)]!).toBeLessThanOrEqual(1.0);
  });

  test("one bad echo (a distance 2.5 m too long) does not drag the answer far", () => {
    const r = rng(5);
    const errors: number[] = [];
    for (let k = 0; k < 40; k++) {
      const { anchors, target, centre } = room(r);
      const obs = anchors.map((p, i) => ({
        position: p,
        distanceM: d(p, target) + gauss(r) * 0.1 + (i === 0 ? 2.5 : 0),
        weight: i === 0 ? 0.3 : 1,
      }));
      errors.push(d(placeDevice(obs, centre)!.position, target));
    }
    errors.sort((a, b) => a - b);
    expect(errors[Math.floor(errors.length / 2)]!).toBeLessThanOrEqual(0.7);
  });

  test("with only two anchors it picks the side closer to the middle of the room", () => {
    const anchors = [
      { position: { x: 0, y: 0 }, distanceM: 3.2, weight: 1 },
      { position: { x: 4, y: 0 }, distanceM: 3.2, weight: 1 },
    ];
    const res = placeDevice(anchors, { x: 2, y: 2 })!;
    expect(res.position.x).toBeCloseTo(2, 1);
    expect(res.position.y).toBeGreaterThan(0);
    const other = placeDevice(anchors, { x: 2, y: -2 })!;
    expect(other.position.y).toBeLessThan(0);
  });

  test("needs at least two anchors", () => {
    expect(placeDevice([], { x: 0, y: 0 })).toBeNull();
    expect(placeDevice([{ position: { x: 1, y: 1 }, distanceM: 2, weight: 1 }], { x: 0, y: 0 })).toBeNull();
  });

  test("ignores readings with no weight or a nonsense distance", () => {
    const anchors = [
      { position: { x: 0, y: 0 }, distanceM: 2.5, weight: 1 },
      { position: { x: 4, y: 0 }, distanceM: 2.5, weight: 1 },
      { position: { x: 2, y: 4 }, distanceM: Number.NaN, weight: 1 },
      { position: { x: 9, y: 9 }, distanceM: 1, weight: 0 },
    ];
    const res = placeDevice(anchors, { x: 2, y: 1 })!;
    expect(Number.isFinite(res.position.x)).toBe(true);
    expect(res.position.y).toBeGreaterThan(0);
  });

  test("reports an uncertainty that grows with sloppier ranging", () => {
    const r = rng(2);
    const { anchors, target, centre } = room(r);
    const tight = placeDevice(anchors.map((p) => ({ position: p, distanceM: d(p, target), weight: 1 })), centre)!;
    const sloppy = placeDevice(
      anchors.map((p, i) => ({ position: p, distanceM: d(p, target) + (i % 2 ? 0.6 : -0.6), weight: 1 })),
      centre,
    )!;
    expect(sloppy.uncertaintyM).toBeGreaterThan(tight.uncertaintyM);
  });
});

describe("buildSingleDeviceSchedule", () => {
  test("only the new device chirps, and the whole thing takes under 3 seconds", () => {
    const s = buildSingleDeviceSchedule("phone-9", 10_000);
    expect(s.schedule.length).toBeGreaterThanOrEqual(2);
    expect(new Set(s.schedule.map((x) => x.nodeId))).toEqual(new Set(["phone-9"]));
    expect(s.totalMs).toBeLessThan(3000);
    const times = s.schedule.map((x) => x.hostTimeMs);
    expect(times).toEqual([...times].sort((a, b) => a - b));
    expect(times[0]!).toBeGreaterThan(10_000);
  });
});
