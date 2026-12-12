import { describe, expect, test } from "bun:test";
import { calibReportSchema } from "@swarm/core";

describe("calibration privacy", () => {
  test("calib.report schema is scalar-only (no raw audio fields)", () => {
    const parsed = calibReportSchema.parse({
      v: 1,
      type: "calib.report",
      sessionId: "s",
      measurements: [
        {
          emitterNodeId: "n",
          rep: 0,
          toaHostMs: 1.2,
          confidence: 0.8,
          peakSample: 12.5,
          snrDb: 20,
        },
      ],
    });
    const keys = Object.keys(parsed.measurements[0]!);
    expect(keys).not.toContain("samples");
    expect(keys).not.toContain("pcm");
    expect(keys).not.toContain("audio");
    expect(keys).not.toContain("buffer");
    // Oversized binary would not parse as JSON measurement object
    const bad = calibReportSchema.safeParse({
      v: 1,
      type: "calib.report",
      sessionId: "s",
      measurements: [{ emitterNodeId: "n", rep: 0, toaHostMs: 1, confidence: 1, pcm: new Array(1e5).fill(0) }],
    });
    // zod strips unknown keys by default — ensure we didn't require binary
    expect(bad.success).toBe(true);
    if (bad.success) {
      expect(
        Object.prototype.hasOwnProperty.call(bad.data.measurements[0], "pcm"),
      ).toBe(false);
    }
  });
});
