import { describe, expect, test } from "bun:test";
import { SurroundEngine } from "./engine";
import { PRESETS, zoneSplitPreset, type SurroundIntensity } from "./presets";
import type { DevicePose, NodeMix } from "../spatial/types";

type T = NonNullable<DevicePose["speakerType"]>;
const dev = (nodeId: string, x: number, y: number, speakerType?: T, active = true): DevicePose => ({
  nodeId,
  position: { x, y },
  active,
  speakerType,
});

const room: DevicePose[] = [
  dev("lap", 0, 0, "laptop"),
  dev("bt", 4, 0, "bluetooth_speaker"),
  dev("ph1", 4, 3, "phone"),
  dev("ph2", 0, 3, "phone"),
  dev("tab", 2, 1.5, "tablet"),
];

function engine(intensity: SurroundIntensity = "balanced", speed: "slow" | "medium" | "dynamic" = "medium") {
  const e = new SurroundEngine();
  e.setPreset("zone_split");
  e.setIntensity(intensity);
  e.setSpeed(speed);
  e.setEnabled(true, 0);
  return e;
}
const at = (e: SurroundEngine, ms: number, devices = room) => e.tick(ms, devices).mixes;
const byId = (mixes: NodeMix[], id: string) => mixes.find((m) => m.nodeId === id)!;

describe("Smart Zone Split preset", () => {
  test("is registered and names who carries the bass", () => {
    expect(PRESETS.zone_split).toBe(zoneSplitPreset);
    expect(zoneSplitPreset.label).toBe("Smart Zone Split");
    const zones = zoneSplitPreset.zones!({
      hostTimeMs: 0,
      epochHostMs: 0,
      devices: room,
      intensity: "balanced",
      speed: "medium",
      enableMix: 1,
    });
    expect([...zones.bassNodeIds].sort()).toEqual(["bt", "lap"]);
  });

  test("bass plays only on laptops and Bluetooth speakers; phones and tablets get none", () => {
    const m = at(engine(), 5000);
    expect(byId(m, "lap").lowGain).toBeGreaterThan(0);
    expect(byId(m, "bt").lowGain).toBeGreaterThan(0);
    for (const id of ["ph1", "ph2", "tab"]) expect(byId(m, id).lowGain).toBe(0);
  });

  test("everybody keeps a mid/high band, within the floor guard", () => {
    const m = at(engine(), 5000);
    for (const x of m) {
      expect(x.highGain).toBeGreaterThan(0.2);
      expect(x.highGain).toBeLessThanOrEqual(1);
    }
  });

  test("the bass is shared equal-power between the bass speakers (and is steady, not swinging)", () => {
    const e = engine("dramatic", "dynamic");
    const lows = [3000, 4100, 5700, 8300].map((t) => at(e, t).filter((x) => x.lowGain! > 0).map((x) => x.lowGain!));
    for (const l of lows) {
      expect(l.length).toBe(2);
      expect(l.reduce((s, g) => s + g * g, 0)).toBeCloseTo(1, 2);
    }
    expect(lows[0]![0]).toBeCloseTo(lows[3]![0]!, 6);
  });

  test("if no speaker can carry bass, nobody loses it", () => {
    const phones = [dev("a", 0, 0, "phone"), dev("b", 3, 0, "tablet"), dev("c", 0, 3)];
    const m = at(engine(), 5000, phones);
    for (const x of m) expect(x.lowGain).toBeGreaterThan(0);
    expect(m.reduce((s, x) => s + x.lowGain! ** 2, 0)).toBeCloseTo(1, 2);
  });

  test("a speaker-type override moves the bass", () => {
    const retyped = room.map((d) => (d.nodeId === "ph1" ? { ...d, speakerType: "laptop" as const } : d));
    const m = at(engine(), 5000, retyped);
    expect(byId(m, "ph1").lowGain).toBeGreaterThan(0);
    expect(byId(m, "lap").lowGain).toBeGreaterThan(0);
  });

  test("offline devices drop out of the split", () => {
    const m = at(
      engine(),
      5000,
      room.map((d) => (d.nodeId === "bt" ? { ...d, active: false } : d)),
    );
    expect(m.find((x) => x.nodeId === "bt")).toBeUndefined();
    expect(byId(m, "lap").lowGain).toBeCloseTo(1, 2); // sole bass speaker now carries it all
  });

  test("mid/high emphasis moves smoothly (no jumps between 30 Hz frames)", () => {
    const e = engine("dramatic", "dynamic");
    let prev = at(e, 2000);
    for (let t = 2033; t < 12000; t += 33) {
      const cur = at(e, t);
      for (const m of cur) expect(Math.abs(m.highGain! - byId(prev, m.nodeId).highGain!)).toBeLessThan(0.08);
      prev = cur;
    }
  });

  test("Intensity widens the mid/high swing", () => {
    const spread = (i: SurroundIntensity) => {
      const e = engine(i, "dynamic");
      let lo = Infinity;
      let hi = -Infinity;
      for (let t = 2000; t < 14000; t += 100) {
        const g = byId(at(e, t), "ph1").highGain!;
        lo = Math.min(lo, g);
        hi = Math.max(hi, g);
      }
      return hi - lo;
    };
    expect(spread("dramatic")).toBeGreaterThan(spread("subtle"));
  });

  test("switched off, it is flat and carries no band split", () => {
    const e = new SurroundEngine();
    e.setPreset("zone_split");
    const m = e.tick(5000, room).mixes;
    for (const x of m) {
      expect(x.lowGain).toBeUndefined();
      expect(x.highGain).toBeUndefined();
    }
  });

  test("no regression: other presets send no band gains and keep their numbers", () => {
    for (const id of ["gentle_drift", "room_orbit", "noop"] as const) {
      const e = new SurroundEngine();
      e.setPreset(id);
      e.setEnabled(true, 0);
      const m = e.tick(5000, room).mixes;
      for (const x of m) {
        expect(x.lowGain).toBeUndefined();
        expect(x.highGain).toBeUndefined();
      }
      expect(m.reduce((s, x) => s + x.gain ** 2, 0)).toBeGreaterThan(0.99);
      expect(m.reduce((s, x) => s + x.gain ** 2, 0)).toBeLessThan(1.1);
    }
  });
});
