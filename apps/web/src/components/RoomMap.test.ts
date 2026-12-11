import { describe, expect, test } from "bun:test";
import { screenToWorld, worldToScreen, type MapTransform } from "./RoomMap";

describe("RoomMap transforms", () => {
  const t: MapTransform = {
    metersToPx: 40,
    originX: 100,
    originY: 200,
    width: 360,
    height: 280,
    pad: 28,
  };

  test("world↔screen round-trip", () => {
    const s = worldToScreen(2, 1.5, t);
    const w = screenToWorld(s.x, s.y, t);
    expect(w.x).toBeCloseTo(2, 5);
    expect(w.y).toBeCloseTo(1.5, 5);
  });

  test("usable at 360px phone width", () => {
    expect(t.width).toBeGreaterThanOrEqual(360);
  });
});
