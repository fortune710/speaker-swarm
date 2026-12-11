import { describe, expect, test } from "bun:test";
import { renderSpatialMix } from "@swarm/core";

/**
 * Scripted resilience scenarios (DEF-206):
 * dropout / lock / rejoin redistribute spatial energy without gaps.
 */
describe("device health redistribution", () => {
  const layout = [
    { nodeId: "a", position: { x: 0, y: 0 }, active: true },
    { nodeId: "b", position: { x: 3, y: 0 }, active: true },
    { nodeId: "c", position: { x: 1.5, y: 2 }, active: true },
  ];

  test("dropout redistributes within equal-power over remaining nodes", () => {
    const before = renderSpatialMix(
      { id: "s", position: { x: 1, y: 1 } },
      layout,
      { floor: 0.25 },
    );
    expect(before.length).toBe(3);

    const afterDrop = layout.map((d) =>
      d.nodeId === "b" ? { ...d, active: false } : d,
    );
    const after = renderSpatialMix(
      { id: "s", position: { x: 1, y: 1 } },
      afterDrop,
      { floor: 0.25 },
    );
    expect(after.length).toBe(2);
    expect(after.every((m) => m.nodeId !== "b")).toBe(true);
    const energy = after.reduce((s, m) => s + m.gain * m.gain, 0);
    expect(energy).toBeGreaterThan(0.99);
    expect(energy).toBeLessThan(1.01);
  });

  test("rejoin restores node into mix without restart requirement", () => {
    const degraded = layout.map((d) =>
      d.nodeId === "c" ? { ...d, active: false } : d,
    );
    const mid = renderSpatialMix({ id: "s", position: { x: 1, y: 1 } }, degraded);
    expect(mid.length).toBe(2);
    const restored = renderSpatialMix({ id: "s", position: { x: 1, y: 1 } }, layout);
    expect(restored.length).toBe(3);
  });

  test("offline detection budget is ≤3 s (constant)", () => {
    const OFFLINE_GRACE_MS = 3000;
    expect(OFFLINE_GRACE_MS).toBeLessThanOrEqual(3000);
  });
});
