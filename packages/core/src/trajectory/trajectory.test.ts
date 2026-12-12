import { describe, expect, test } from "bun:test";
import {
  flickTargetDevice,
  launchThrow,
  stepTrajectory,
  swipeToVelocity,
} from "./physics";
import { renderSpatialMix, sumSquares } from "../spatial/mixer";
import type { DevicePose } from "../spatial/types";

describe("trajectory physics", () => {
  test("straight path moves monotonically toward target", () => {
    let s = launchThrow({
      origin: { x: 0, y: 0 },
      velocity: { x: 2, y: 0 },
    });
    const xs: number[] = [];
    for (let i = 0; i < 40; i++) {
      s = stepTrajectory(s, 0.05, { friction: 0.1 });
      xs.push(s.position.x);
    }
    for (let i = 1; i < xs.length; i++) {
      expect(xs[i]!).toBeGreaterThanOrEqual(xs[i - 1]! - 1e-9);
    }
  });

  test("wall bounce reverses velocity component", () => {
    let s = launchThrow({
      origin: { x: 0.9, y: 0.5 },
      velocity: { x: 3, y: 0 },
    });
    s = stepTrajectory(s, 0.1, {
      bounds: { minX: 0, minY: 0, maxX: 1, maxY: 1 },
      friction: 0,
      energyDecay: 0,
      stopSpeed: 0,
    });
    expect(s.velocity.x).toBeLessThan(0);
  });

  test("stop when energy/speed depleted", () => {
    let s = launchThrow({
      origin: { x: 0, y: 0 },
      velocity: { x: 0.2, y: 0 },
    });
    for (let i = 0; i < 200; i++) {
      s = stepTrajectory(s, 0.05, { friction: 2, energyDecay: 1, stopSpeed: 0.05 });
    }
    expect(s.alive).toBe(false);
  });

  test("handoff between devices stays equal-power", () => {
    const devices: DevicePose[] = [
      { nodeId: "a", position: { x: 0, y: 0 }, active: true },
      { nodeId: "b", position: { x: 2, y: 0 }, active: true },
      { nodeId: "c", position: { x: 4, y: 0 }, active: true },
    ];
    let s = launchThrow({
      origin: { x: 0, y: 0 },
      velocity: { x: 3, y: 0 },
      target: { x: 4, y: 0 },
    });
    for (let i = 0; i < 30; i++) {
      s = stepTrajectory(s, 0.05, { friction: 0.2 });
      const mix = renderSpatialMix(
        { id: "throw", position: s.position, velocity: s.velocity },
        devices,
        { floor: 0.25 },
      );
      const ss = sumSquares(mix.map((m) => m.gain));
      expect(ss).toBeGreaterThan(0.99);
      expect(ss).toBeLessThan(1.01);
    }
  });

  test("flick targets device along swipe vector", () => {
    const id = flickTargetDevice(
      { x: 0, y: 0 },
      { x: 1, y: 0.05 },
      [
        { nodeId: "a", position: { x: 3, y: 0 } },
        { nodeId: "b", position: { x: 1, y: 3 } },
      ],
    );
    expect(id).toBe("a");
  });

  test("swipeToVelocity scales with map meters/px", () => {
    const v = swipeToVelocity(100, 0, 100, 0.01, 1);
    expect(v.x).toBeCloseTo(10, 5);
  });
});
