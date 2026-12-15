import { describe, expect, test } from "bun:test";
import { can } from "../roles/permissions";
import { PROTOCOL_VERSION } from "./types";
import { clientMessageSchema, safeParseMessage, serverMessageSchema } from "./schemas";

const v = PROTOCOL_VERSION;

describe("device.set / device.state", () => {
  test("device.set accepts a partial update", () => {
    const ok = clientMessageSchema.safeParse({ v, type: "device.set", nodeId: "n1", muted: true });
    expect(ok.success).toBe(true);
    expect(
      clientMessageSchema.safeParse({
        v,
        type: "device.set",
        nodeId: "n1",
        solo: true,
        displayName: "Kitchen",
        speakerType: "laptop",
      }).success,
    ).toBe(true);
  });

  test("device.set rejects a bad speaker type, an empty or oversized name, and a missing node", () => {
    expect(
      clientMessageSchema.safeParse({ v, type: "device.set", nodeId: "n1", speakerType: "toaster" }).success,
    ).toBe(false);
    expect(
      clientMessageSchema.safeParse({ v, type: "device.set", nodeId: "n1", displayName: "" }).success,
    ).toBe(false);
    expect(
      clientMessageSchema.safeParse({ v, type: "device.set", nodeId: "n1", displayName: "x".repeat(41) })
        .success,
    ).toBe(false);
    expect(clientMessageSchema.safeParse({ v, type: "device.set", muted: true }).success).toBe(false);
  });

  test("device.state is a server message listing every device's settings", () => {
    const msg = {
      v,
      type: "device.state",
      devices: [{ nodeId: "n1", muted: false, solo: true, levelGain: 0.8, speakerType: "phone" }],
    };
    expect(serverMessageSchema.safeParse(msg).success).toBe(true);
    expect(safeParseMessage(msg).success).toBe(true);
    expect(
      serverMessageSchema.safeParse({ ...msg, devices: [{ nodeId: "n1", muted: false, solo: false, levelGain: 3 }] })
        .success,
    ).toBe(false);
  });

  test("only the host may send them", () => {
    expect(can("host", "device.set")).toBe(true);
    expect(can("controller", "device.set")).toBe(false);
    expect(can("node", "device.set")).toBe(false);
    expect(can("node", "device.state")).toBe(false);
  });

  test("room.join may carry a speaker-type guess; spatial mixes may carry band gains", () => {
    expect(
      clientMessageSchema.safeParse({ v, type: "room.join", code: "ABCD", speakerType: "tablet" }).success,
    ).toBe(true);
    const frame = serverMessageSchema.parse({
      v,
      type: "spatial.frame",
      hostTimeMs: 1,
      position: { x: 0, y: 0 },
      mixes: [{ nodeId: "a", gain: 0.5, lowGain: 0, highGain: 1 }],
    });
    expect(frame.type === "spatial.frame" && frame.mixes[0]!.lowGain).toBe(0);
  });
});

describe("device.normalize and level measurements", () => {
  test("device.normalize is a host-only request with no body", () => {
    expect(clientMessageSchema.safeParse({ v, type: "device.normalize" }).success).toBe(true);
    expect(can("host", "device.normalize")).toBe(true);
    expect(can("node", "device.normalize")).toBe(false);
    expect(can("controller", "device.normalize")).toBe(false);
  });

  test("a calibration measurement may carry a scalar level", () => {
    const ok = clientMessageSchema.safeParse({
      v,
      type: "calib.report",
      sessionId: "s",
      measurements: [{ emitterNodeId: "a", rep: 0, toaHostMs: 1, confidence: 0.9, levelDb: -12.5 }],
    });
    expect(ok.success).toBe(true);
    const bad = clientMessageSchema.safeParse({
      v,
      type: "calib.report",
      sessionId: "s",
      measurements: [{ emitterNodeId: "a", rep: 0, toaHostMs: 1, confidence: 0.9, levelDb: Number.NaN }],
    });
    expect(bad.success).toBe(false);
  });
});

describe("audio.energy message", () => {
  test("carries only scalars and is host-only", () => {
    const ok = { v, type: "audio.energy", level: 0.4, beatCount: 12, beat: true };
    expect(clientMessageSchema.safeParse(ok).success).toBe(true);
    expect(can("host", "audio.energy")).toBe(true);
    expect(can("node", "audio.energy")).toBe(false);
    expect(can("controller", "audio.energy")).toBe(false);
  });
  test("rejects out-of-range or non-numeric values", () => {
    expect(clientMessageSchema.safeParse({ v, type: "audio.energy", level: 2, beatCount: 0 }).success).toBe(false);
    expect(clientMessageSchema.safeParse({ v, type: "audio.energy", level: 0.5, beatCount: -1 }).success).toBe(false);
    expect(clientMessageSchema.safeParse({ v, type: "audio.energy", level: "x", beatCount: 0 }).success).toBe(false);
  });
  test("energy_reactive is a valid preset id", () => {
    expect(clientMessageSchema.safeParse({ v, type: "surround.set", presetId: "energy_reactive" }).success).toBe(true);
  });
});

describe("calib.single message", () => {
  test("names one speaker and is host-only", () => {
    expect(clientMessageSchema.safeParse({ v, type: "calib.single", nodeId: "n1" }).success).toBe(true);
    expect(clientMessageSchema.safeParse({ v, type: "calib.single" }).success).toBe(false);
    expect(can("host", "calib.single")).toBe(true);
    expect(can("node", "calib.single")).toBe(false);
    expect(can("controller", "calib.single")).toBe(false);
  });
});

describe("spotlight.state message", () => {
  test("is a server message naming the speakers in the spotlight", () => {
    const ok = {
      v,
      type: "spotlight.state",
      active: true,
      targetNodeIds: ["n1"],
      startedHostMs: 1000,
      rampMs: 250,
      holdMs: 3000,
      releaseMs: 2500,
    };
    expect(serverMessageSchema.safeParse(ok).success).toBe(true);
    expect(serverMessageSchema.safeParse({ ...ok, targetNodeIds: "n1" }).success).toBe(false);
    expect(can("host", "spotlight.state")).toBe(true);
    expect(can("node", "spotlight.state")).toBe(false);
  });
});
