/// <reference types="bun" />
import { describe, expect, test } from "bun:test";

import { FakeTimers } from "../playback/FakeTimers";
import { startHostCalibration } from "./startHostCalibration";

describe("startHostCalibration", () => {
  test("prepares every node, then starts the schedule 400 ms later", () => {
    const timers = new FakeTimers();
    const sent: { type: string; [k: string]: unknown }[] = [];
    const sessionId = startHostCalibration({
      send: (m) => sent.push(m as never),
      nodeIds: ["a", "b"],
      hostNowMs: () => timers.now,
      timers,
      newId: () => "sess1",
    });
    expect(sessionId).toBe("sess1");
    expect(sent).toEqual([{ type: "calib.prepare", sessionId: "sess1" }]);
    timers.advance(400);
    expect(sent[1]).toMatchObject({ type: "calib.start", sessionId: "sess1", reps: 1 });
    const schedule = sent[1]!.schedule as { nodeId: string; hostTimeMs: number }[];
    expect(schedule.map((s) => s.nodeId)).toEqual(["a", "b"]);
    expect(schedule[0]!.hostTimeMs).toBeGreaterThan(timers.now);
  });

  test("with nobody to measure it does nothing", () => {
    const sent: unknown[] = [];
    const id = startHostCalibration({
      send: (m) => sent.push(m),
      nodeIds: [],
      hostNowMs: () => 0,
      timers: new FakeTimers(),
      newId: () => "x",
    });
    expect(id).toBeNull();
    expect(sent).toEqual([]);
  });
});
