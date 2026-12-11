import { describe, expect, test } from "bun:test";
import { assertNoRawAudio, evaluateMetrics } from "./targets";

describe("metrics evaluation", () => {
  test("pass/fail against PRD §9 targets", () => {
    const ev = evaluateMetrics({
      timeToJoinMs: 8000,
      localizationErrorM: 0.4,
      interDeviceSkewMs: 12,
      throwLatencyMs: 70,
      surroundSessionMs: 30 * 60 * 1000,
      surroundGlitchCount: 0,
    });
    expect(ev.every((e) => e.pass === true)).toBe(true);
  });

  test("rejects raw mic audio in telemetry", () => {
    expect(() => assertNoRawAudio({ skewMs: 10 })).not.toThrow();
    expect(() => assertNoRawAudio({ pcm: [0.1, 0.2] })).toThrow();
    expect(() =>
      assertNoRawAudio({ samples: Array.from({ length: 300 }, (_, i) => i) }),
    ).toThrow();
  });
});
