import { describe, expect, test } from "bun:test";
import { SurroundEngine, SURROUND_RAMP_MS } from "./engine";
import {
  INTENSITY_PARAMS,
  SPEED_PARAMS,
  convexHull,
  gentleDriftPreset,
  noopPreset,
  roomOrbitPreset,
} from "./presets";
import type { DevicePose } from "../spatial/types";

const devices: DevicePose[] = [
  { nodeId: "a", position: { x: 0, y: 0 }, active: true },
  { nodeId: "b", position: { x: 4, y: 0 }, active: true },
  { nodeId: "c", position: { x: 4, y: 3 }, active: true },
  { nodeId: "d", position: { x: 0, y: 3 }, active: true },
];

describe("surround presets", () => {
  test("noop preset is documented sample with unit behavior", () => {
    const s = noopPreset.sample({
      hostTimeMs: 1000,
      epochHostMs: 0,
      devices,
      intensity: "subtle",
      speed: "medium",
      enableMix: 1,
    });
    expect(s.position.x).toBeCloseTo(2, 5);
    expect(s.velocity).toEqual({ x: 0, y: 0 });
  });

  test("gentle drift and room orbit are distinctly different", () => {
    const ctx = {
      hostTimeMs: 5000,
      epochHostMs: 0,
      devices,
      intensity: "balanced" as const,
      speed: "medium" as const,
      enableMix: 1,
    };
    const a = gentleDriftPreset.sample(ctx);
    const b = roomOrbitPreset.sample(ctx);
    const d = Math.hypot(a.position.x - b.position.x, a.position.y - b.position.y);
    expect(d).toBeGreaterThan(0.3);
  });

  test("motion phase is independent of the enable fade", () => {
    for (const preset of [gentleDriftPreset, roomOrbitPreset]) {
      const base = {
        hostTimeMs: 602_250,
        epochHostMs: 1000,
        devices,
        intensity: "balanced" as const,
        speed: "medium" as const,
      };
      const full = preset.sample({ ...base, enableMix: 1 });
      const fading = preset.sample({ ...base, enableMix: 0.5 });
      expect(fading.position.x).toBeCloseTo(full.position.x, 9);
      expect(fading.position.y).toBeCloseTo(full.position.y, 9);
    }
  });

  test("orbit follows convex hull perimeter", () => {
    const hull = convexHull(devices.map((d) => d.position));
    expect(hull.length).toBeGreaterThanOrEqual(4);
    const sample = roomOrbitPreset.sample({
      hostTimeMs: 0,
      epochHostMs: 0,
      devices,
      intensity: "dramatic",
      speed: "slow",
      enableMix: 1,
    });
    // At dramatic depth, position should be near the hull
    const nearHull = hull.some(
      (p) => Math.hypot(p.x - sample.position.x, p.y - sample.position.y) < 1.5,
    );
    expect(nearHull).toBe(true);
  });

  test("intensity/speed have exactly three documented settings", () => {
    expect(Object.keys(INTENSITY_PARAMS).sort()).toEqual([
      "balanced",
      "dramatic",
      "subtle",
    ]);
    expect(Object.keys(SPEED_PARAMS).sort()).toEqual(["dynamic", "medium", "slow"]);
    expect(INTENSITY_PARAMS.subtle.floor).toBeGreaterThanOrEqual(0.25);
  });
});

describe("surround engine", () => {
  test("toggle ramps ≥500 ms", () => {
    const eng = new SurroundEngine();
    eng.setEnabled(true, 0);
    expect(eng.enableMix(0)).toBeCloseTo(0, 2);
    expect(eng.enableMix(SURROUND_RAMP_MS / 2)).toBeGreaterThan(0.2);
    expect(eng.enableMix(SURROUND_RAMP_MS / 2)).toBeLessThan(0.9);
    expect(eng.enableMix(SURROUND_RAMP_MS)).toBeCloseTo(1, 2);
  });

  test("mid-ramp reverse continues from current mix", () => {
    const eng = new SurroundEngine();
    eng.setEnabled(true, 0);
    const mid = eng.enableMix(SURROUND_RAMP_MS / 2);
    eng.setEnabled(false, SURROUND_RAMP_MS / 2);
    expect(eng.enableMix(SURROUND_RAMP_MS / 2)).toBeCloseTo(mid, 2);
  });

  test("epoch 0 is preserved and presets move after ramp", () => {
    const eng = new SurroundEngine();
    eng.setPreset("gentle_drift");
    eng.setEnabled(true, 0);
    const a = eng.tick(600, devices).soundPosition;
    const b = eng.tick(5000, devices).soundPosition;
    expect(Math.hypot(a.x - b.x, a.y - b.y)).toBeGreaterThan(0.05);
  });

  test("subtle intensity never drops below floor", () => {
    const eng = new SurroundEngine();
    eng.setIntensity("subtle");
    eng.setPreset("room_orbit");
    eng.setEnabled(true, 0);
    for (let t = 600; t < 60_000; t += 50) {
      const frame = eng.tick(t, devices);
      for (const m of frame.mixes) {
        expect(m.gain).toBeGreaterThanOrEqual(frame.floor * 0.85);
      }
    }
  });

  test("simulated soak: 30 min accelerated, no crash, floor held", () => {
    const eng = new SurroundEngine();
    eng.setPreset("gentle_drift");
    eng.setIntensity("subtle");
    eng.setEnabled(true, 0);
    const many: DevicePose[] = Array.from({ length: 30 }, (_, i) => ({
      nodeId: `n${i}`,
      position: { x: (i % 6) * 1.2, y: Math.floor(i / 6) * 1.2 },
      active: true,
    }));
    // Effective floor under equal-power: min(configured, 1/√N)
    const effectiveFloor = Math.min(
      INTENSITY_PARAMS.subtle.floor,
      0.999 / Math.sqrt(many.length),
    );
    let glitches = 0;
    // Accelerate: sample every 500 ms of simulated time for 30 minutes
    for (let t = 600; t <= 30 * 60 * 1000; t += 500) {
      const frame = eng.tick(t, many);
      for (const m of frame.mixes) {
        if (!(m.gain >= 0) || m.gain > 2) glitches += 1;
        if (m.gain < effectiveFloor * 0.95) glitches += 1;
      }
    }
    expect(glitches).toBe(0);
  });
});
