import { describe, expect, test } from "bun:test";
import {
  endpointIdFromNodeId,
  endpointNodeId,
  measurementOutcome,
  missingMicMessage,
  offsetsFromLatencyState,
  splitCalibrationSlots,
} from "./endpointCalibration";

describe("speaker ids", () => {
  test("the node id is the endpoint id with the server's prefix, and round-trips", () => {
    expect(endpointNodeId("JBL Flip 6")).toBe("ep:JBL Flip 6");
    expect(endpointIdFromNodeId("ep:JBL Flip 6")).toBe("JBL Flip 6");
  });
  test("a phone's node id is not a speaker", () => {
    expect(endpointIdFromNodeId("a1b2c3")).toBeNull();
    expect(endpointIdFromNodeId("ep:")).toBeNull();
  });
});

describe("offsetsFromLatencyState", () => {
  const lat = (nodeId: string, m: number, t = 0) => ({ nodeId, measuredOutputLatencyMs: m, delayTrimMs: t });

  test("measured delay plus trim, for the speakers that are playing", () => {
    const out = offsetsFromLatencyState([lat("ep:A", 180, 5), lat("ep:B", 90)], ["A", "B"]);
    expect(out).toEqual({ A: 185, B: 90 });
  });
  test("ignores phones, speakers that are not playing, and bad numbers", () => {
    const out = offsetsFromLatencyState(
      [lat("phone1", 120), lat("ep:C", 100), lat("ep:A", Number.NaN), lat("ep:B", 70)],
      ["A", "B"],
    );
    expect(out).toEqual({ B: 70 });
  });
  test("never asks for a negative delay", () => {
    expect(offsetsFromLatencyState([lat("ep:A", 10, -50)], ["A"])).toEqual({ A: 0 });
  });
});

describe("splitCalibrationSlots", () => {
  const sched = [
    { nodeId: "me", hostTimeMs: 1000, rep: 0 },
    { nodeId: "ep:A", hostTimeMs: 1500, rep: 0 },
    { nodeId: "other", hostTimeMs: 2000, rep: 0 },
    { nodeId: "ep:B", hostTimeMs: 2500, rep: 1 },
  ];
  test("my own slots stay in the browser; my speakers' slots go native", () => {
    const { web, native } = splitCalibrationSlots(sched, "me", ["A", "B"]);
    expect(web).toEqual([{ nodeId: "me", hostTimeMs: 1000, rep: 0 }]);
    expect(native).toEqual([
      { endpointId: "A", hostTimeMs: 1500, rep: 0 },
      { endpointId: "B", hostTimeMs: 2500, rep: 1 },
    ]);
  });
  test("a speaker I do not own is not played by me", () => {
    const { native } = splitCalibrationSlots(sched, "me", ["A"]);
    expect(native.map((s) => s.endpointId)).toEqual(["A"]);
  });
  test("with no node id and no speakers nothing is played", () => {
    expect(splitCalibrationSlots(sched, undefined, [])).toEqual({ web: [], native: [] });
  });
});

describe("measurementOutcome", () => {
  test("a speaker is measured when its timestamp moved; otherwise it is missing", () => {
    const out = measurementOutcome(["A", "B", "C"], { "ep:A": 100, "ep:B": 100 }, { "ep:A": 200, "ep:B": 100, "ep:C": 300 });
    expect(out).toEqual({ measured: ["A", "C"], missing: ["B"] });
  });
  test("nothing changed means every speaker is missing", () => {
    expect(measurementOutcome(["A"], {}, {})).toEqual({ measured: [], missing: ["A"] });
  });
});

describe("missingMicMessage", () => {
  test("names the speakers and says what to do", () => {
    const m = missingMicMessage(["JBL Flip 6", "Sony"]);
    expect(m).toContain("JBL Flip 6");
    expect(m).toContain("Sony");
    expect(m.toLowerCase()).toContain("microphone");
    expect(m.toLowerCase()).toContain("phone");
  });
});
