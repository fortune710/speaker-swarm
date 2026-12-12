import { describe, expect, test } from "bun:test";
import { MemoryStateStore, defaultRoomDurableState } from "./store";

describe("durable room state store", () => {
  test("memory store round-trips layout/latency/surround", async () => {
    const store = new MemoryStateStore();
    const state = defaultRoomDurableState();
    state.layoutNodes = [
      {
        nodeId: "a",
        position: { x: 1, y: 2 },
        uncertaintyM: 0.2,
        calibrated: true,
        manualOverride: false,
      },
    ];
    state.latencyByNode.a = {
      measuredOutputLatencyMs: 120,
      delayTrimMs: -5,
      sessionId: "s1",
      calibratedAtHostMs: 1,
      skewWarning: true,
    };
    state.surround.enabled = true;
    state.surround.presetId = "room_orbit";
    await store.putRoomState("ABCD", state, 60_000);
    const got = await store.getRoomState("ABCD");
    expect(got?.layoutNodes[0]?.position).toEqual({ x: 1, y: 2 });
    expect(got?.latencyByNode.a?.measuredOutputLatencyMs).toBe(120);
    expect(got?.surround.presetId).toBe("room_orbit");
    await store.close();
  });
});
