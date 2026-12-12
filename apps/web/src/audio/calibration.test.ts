import { describe, expect, test } from "bun:test";
import { buildCalibrationSchedule } from "./calibration";

describe("calibration schedule budget", () => {
  test("15 nodes fit in <10 s", () => {
    const nodes = Array.from({ length: 15 }, (_, i) => `n${i}`);
    const { schedule, totalMs } = buildCalibrationSchedule(nodes, 1_000_000, {
      chirpMs: 300,
      guardMs: 150,
      reps: 1,
    });
    expect(schedule).toHaveLength(15);
    expect(totalMs).toBeLessThan(10_000);
    // ~500 prep + 15*450 = 7250
    expect(totalMs).toBeLessThanOrEqual(8000);
  });
});
