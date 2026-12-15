import { describe, expect, test } from "bun:test";
import type { DevicePose } from "../spatial/types";
import { INTENSITY_PARAMS } from "./presets";
import { SurroundEngine } from "./engine";

const devices: DevicePose[] = [
  { nodeId: "a", position: { x: 0, y: 0 }, active: true },
  { nodeId: "b", position: { x: 4, y: 0 }, active: true },
  { nodeId: "c", position: { x: 4, y: 3 }, active: true },
  { nodeId: "d", position: { x: 0, y: 3 }, active: true },
];
const centroid = { x: 2, y: 1.5 };
const dist = (p: { x: number; y: number }, q: { x: number; y: number }) => Math.hypot(p.x - q.x, p.y - q.y);

function engine(intensity: "subtle" | "balanced" | "dramatic" = "balanced", speed: "slow" | "medium" | "dynamic" = "medium") {
  const e = new SurroundEngine();
  e.setPreset("energy_reactive");
  e.setIntensity(intensity);
  e.setSpeed(speed);
  e.setEnabled(true, 0);
  return e;
}

describe("Energy-Reactive preset", () => {
  test("in silence the emphasis rests at the middle of the room", () => {
    const e = engine();
    for (const t of [3000, 5000, 9000]) {
      const f = e.tick(t, devices, { level: 0, beatCount: 0 });
      expect(dist(f.soundPosition, centroid)).toBeLessThan(1e-6);
    }
  });

  test("with no energy information it behaves like silence (calm default)", () => {
    const f = engine().tick(5000, devices);
    expect(dist(f.soundPosition, centroid)).toBeLessThan(1e-6);
  });

  test("each beat hands the emphasis to the next speaker", () => {
    const e = engine("dramatic");
    const nearest = (beat: number) => {
      const f = e.tick(5000, devices, { level: 1, beatCount: beat });
      return devices
        .map((d) => [d.nodeId, dist(f.soundPosition, d.position)] as const)
        .sort((x, y) => x[1] - y[1])[0]![0];
    };
    const seq = [0, 1, 2, 3, 4].map(nearest);
    expect(new Set(seq.slice(0, 4)).size).toBe(4);
    expect(seq[4]).toBe(seq[0]);
  });

  test("louder music pushes the emphasis further from the centre", () => {
    const e = engine();
    const far = (level: number) => dist(e.tick(5000, devices, { level, beatCount: 1 }).soundPosition, centroid);
    expect(far(0.2)).toBeLessThan(far(0.6));
    expect(far(0.6)).toBeLessThan(far(1));
  });

  test("Intensity scales the response: subtle < balanced < dramatic", () => {
    const far = (i: "subtle" | "balanced" | "dramatic") =>
      dist(engine(i).tick(5000, devices, { level: 0.8, beatCount: 2 }).soundPosition, centroid);
    expect(far("subtle")).toBeLessThan(far("balanced"));
    expect(far("balanced")).toBeLessThan(far("dramatic"));
  });

  test("Speed changes how fast the background drift moves", () => {
    const at = (s: "slow" | "dynamic") =>
      engine("balanced", s).tick(3000, devices, { level: 0.5, beatCount: 0 }).soundPosition;
    expect(dist(at("slow"), at("dynamic"))).toBeGreaterThan(0.01);
  });

  test("the floor guard holds for every speaker over random energy streams", () => {
    const e = engine("dramatic", "dynamic");
    let seed = 42;
    const rnd = () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 0xffffffff);
    const eff = Math.min(INTENSITY_PARAMS.dramatic.floor, 0.999 / Math.sqrt(devices.length));
    let beat = 0;
    for (let t = 1000; t < 60_000; t += 33) {
      if (rnd() < 0.08) beat++;
      const f = e.tick(t, devices, { level: rnd(), beatCount: beat });
      for (const m of f.mixes) expect(m.gain).toBeGreaterThanOrEqual(eff - 1e-9);
      expect(f.mixes.every((m) => m.lowGain === undefined)).toBe(true);
    }
  });

  test("other presets ignore energy completely", () => {
    const e = new SurroundEngine();
    e.setPreset("gentle_drift");
    e.setEnabled(true, 0);
    const a = e.tick(5000, devices, { level: 1, beatCount: 3 });
    const b = e.tick(5000, devices);
    expect(a.soundPosition).toEqual(b.soundPosition);
  });
});
