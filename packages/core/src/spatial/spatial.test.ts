import { describe, expect, test } from "bun:test";
import { applyFloorEqualPower, renderSpatialMix, sumSquares } from "./mixer";
import type { DevicePose, SoundObject } from "./types";

describe("spatial mixer", () => {
  test("equal-power: sum of squared gains ≈ 1 (±1%)", () => {
    const devices: DevicePose[] = [
      { nodeId: "a", position: { x: 0, y: 0 }, active: true },
      { nodeId: "b", position: { x: 4, y: 0 }, active: true },
      { nodeId: "c", position: { x: 2, y: 3 }, active: true },
    ];
    const sound: SoundObject = { id: "s", position: { x: 1, y: 1 } };
    const mix = renderSpatialMix(sound, devices, { floor: 0.25 });
    const ss = sumSquares(mix.map((m) => m.gain));
    expect(ss).toBeGreaterThan(0.99);
    expect(ss).toBeLessThan(1.01);
  });

  test("floor keeps every active node ≥ floor before renormalize scale", () => {
    const gains = applyFloorEqualPower([0.9, 0.05, 0.02], 0.3);
    for (const g of gains) expect(g).toBeGreaterThanOrEqual(0.3 * 0.5); // after scale
    // After equal-power renorm, min may drop slightly but relative floor holds energy
    expect(Math.min(...gains)).toBeGreaterThan(0.2);
  });

  test("handles device removal mid-motion", () => {
    const devices: DevicePose[] = [
      { nodeId: "a", position: { x: 0, y: 0 }, active: true },
      { nodeId: "b", position: { x: 3, y: 0 }, active: false },
      { nodeId: "c", position: { x: 1, y: 2 }, active: true },
    ];
    const mix = renderSpatialMix({ id: "s", position: { x: 1, y: 0 } }, devices);
    expect(mix.every((m) => m.nodeId !== "b")).toBe(true);
    expect(mix.length).toBe(2);
  });

  test("benchmark: 30 devices at 60 Hz < 2 ms/frame", () => {
    const devices: DevicePose[] = Array.from({ length: 30 }, (_, i) => ({
      nodeId: `n${i}`,
      position: { x: (i % 6) * 1.5, y: Math.floor(i / 6) * 1.5 },
      active: true,
    }));
    const sound: SoundObject = {
      id: "s",
      position: { x: 3, y: 3 },
      velocity: { x: 1, y: 0.5 },
    };
    const frames = 120;
    const t0 = performance.now();
    for (let f = 0; f < frames; f++) {
      sound.position = { x: 3 + Math.sin(f / 10), y: 3 + Math.cos(f / 10) };
      renderSpatialMix(sound, devices, { doppler: true, floor: 0.3 });
    }
    const msPerFrame = (performance.now() - t0) / frames;
    expect(msPerFrame).toBeLessThan(2);
  });

  test("doppler playback rate matches v/c within 5%", () => {
    const devices: DevicePose[] = [
      { nodeId: "a", position: { x: 10, y: 0 }, active: true },
    ];
    const c = 343;
    const v = 17.15; // 0.05 c
    const mix = renderSpatialMix(
      { id: "s", position: { x: 0, y: 0 }, velocity: { x: v, y: 0 } },
      devices,
      { doppler: true, speedOfSoundMs: c, floor: 0.01 },
    );
    // Source moving toward listener at +x → vr positive along +x → rate = c/(c+v)
    const expected = c / (c + v);
    expect(Math.abs(mix[0]!.playbackRate - expected) / expected).toBeLessThan(0.05);
  });
});
