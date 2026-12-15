/// <reference types="bun" />
import { describe, expect, test } from "bun:test";
import type { PresenceNode } from "@swarm/core/protocol";

import { computeNodeHealth, initialRoomState, roomReducer, type RoomState } from "./roomReducer";

const node = (nodeId: string, extra: Partial<PresenceNode> = {}): PresenceNode => ({
  nodeId,
  role: "node",
  connected: true,
  lastSeenHostMs: 0,
  ...extra,
});

const joined = (): RoomState =>
  roomReducer(initialRoomState, {
    type: "joined",
    session: { code: "ABCD", nodeId: "me", role: "node", resumeToken: "r1", joinToken: "t1" },
    nodes: [node("host", { role: "host" }), node("me")],
    throwAllowed: true,
  });

describe("roomReducer", () => {
  test("starts idle and disconnected", () => {
    expect(initialRoomState.status).toBe("idle");
    expect(initialRoomState.nodes).toEqual([]);
    expect(initialRoomState.serverReachable).toBe(false);
  });

  test("connecting clears earlier errors and notices", () => {
    const failed = roomReducer(initialRoomState, { type: "failed", error: "boom" });
    const next = roomReducer({ ...failed, notice: "old" }, { type: "connecting" });
    expect(next.status).toBe("connecting");
    expect(next.error).toBeUndefined();
    expect(next.notice).toBeUndefined();
  });

  test("joined stores the session, nodes and throw permission", () => {
    const s = joined();
    expect(s.status).toBe("joined");
    expect(s.session?.nodeId).toBe("me");
    expect(s.nodes).toHaveLength(2);
    expect(s.throwAllowed).toBe(true);
    expect(s.error).toBeUndefined();
  });

  test("presence.update replaces the node list", () => {
    const s = roomReducer(joined(), { type: "presence", nodes: [node("me")] });
    expect(s.nodes.map((n) => n.nodeId)).toEqual(["me"]);
  });

  test("presence delta adds, updates and removes nodes", () => {
    let s = joined();
    s = roomReducer(s, { type: "presenceDelta", added: [node("n2")] });
    expect(s.nodes.map((n) => n.nodeId)).toEqual(["host", "me", "n2"]);

    s = roomReducer(s, { type: "presenceDelta", updated: [node("n2", { displayName: "Kitchen" })] });
    expect(s.nodes.find((n) => n.nodeId === "n2")?.displayName).toBe("Kitchen");

    s = roomReducer(s, { type: "presenceDelta", removed: ["n2"] });
    expect(s.nodes.map((n) => n.nodeId)).toEqual(["host", "me"]);
  });

  test("presence delta ignores duplicate adds", () => {
    const s = roomReducer(joined(), { type: "presenceDelta", added: [node("me")] });
    expect(s.nodes.filter((n) => n.nodeId === "me")).toHaveLength(1);
  });

  test("an update for this device changes our own role", () => {
    const s = roomReducer(joined(), {
      type: "presenceDelta",
      updated: [node("me", { role: "controller" })],
    });
    expect(s.session?.role).toBe("controller");
  });

  test("room.closed returns to idle with a reason-specific notice", () => {
    const hostLeft = roomReducer(joined(), { type: "closed", reason: "host_left" });
    expect(hostLeft.status).toBe("idle");
    expect(hostLeft.session).toBeUndefined();
    expect(hostLeft.nodes).toEqual([]);
    expect(hostLeft.notice).toBe("The host closed the room.");
    expect(roomReducer(joined(), { type: "closed", reason: "idle" }).notice).toBe(
      "The room closed after being idle.",
    );
    expect(roomReducer(joined(), { type: "closed", reason: "explicit" }).notice).toBe(
      "The room was closed.",
    );
  });

  test("closing keeps the server reachable flag", () => {
    const s = roomReducer(
      roomReducer(joined(), { type: "reachable", reachable: true }),
      { type: "closed", reason: "idle" },
    );
    expect(s.serverReachable).toBe(true);
  });

  test("an error before joining puts us in the error state", () => {
    const s = roomReducer(initialRoomState, { type: "failed", error: "No room found" });
    expect(s.status).toBe("error");
    expect(s.error).toBe("No room found");
  });

  test("an error after joining keeps us joined", () => {
    const s = roomReducer(joined(), { type: "failed", error: "Something minor" });
    expect(s.status).toBe("joined");
    expect(s.error).toBe("Something minor");
  });

  test("a fatal rejection clears membership and exposes the error", () => {
    const s = roomReducer(joined(), { type: "rejected", error: "Room expired" });
    expect(s.status).toBe("error");
    expect(s.session).toBeUndefined();
    expect(s.nodes).toEqual([]);
    expect(s.error).toBe("Room expired");
  });

  test("clock updates only apply while joined", () => {
    const clock = { offsetMs: 12, medianRttMs: 30, samples: 5 };
    expect(roomReducer(initialRoomState, { type: "clock", clock }).clock.samples).toBe(0);
    expect(roomReducer(joined(), { type: "clock", clock }).clock).toEqual(clock);
  });

  test("leave resets everything but keeps reachability", () => {
    const s = roomReducer(
      roomReducer(joined(), { type: "reachable", reachable: true }),
      { type: "left" },
    );
    expect(s.status).toBe("idle");
    expect(s.session).toBeUndefined();
    expect(s.serverReachable).toBe(true);
  });
});

describe("computeNodeHealth", () => {
  test("ok when foregrounded with a healthy battery", () => {
    expect(computeNodeHealth({ visible: true, batteryLevel: 0.8 })).toEqual({
      status: "ok",
      visibility: "visible",
      batteryLevel: 0.8,
    });
  });

  test("degraded when backgrounded", () => {
    expect(computeNodeHealth({ visible: false, batteryLevel: 0.8 }).status).toBe("degraded");
    expect(computeNodeHealth({ visible: false }).visibility).toBe("hidden");
  });

  test("low_battery at 15% or below, even when visible", () => {
    expect(computeNodeHealth({ visible: true, batteryLevel: 0.15 }).status).toBe("low_battery");
    expect(computeNodeHealth({ visible: true, batteryLevel: 0.16 }).status).toBe("ok");
  });

  test("an unknown battery level is omitted", () => {
    expect(computeNodeHealth({ visible: true }).batteryLevel).toBeUndefined();
  });
});

describe("roomReducer playback", () => {
  test("starts with idle playback", () => {
    expect(initialRoomState.playback).toEqual({ status: "idle", assetId: null, skewMs: null });
  });

  test("playback updates are stored while joined", () => {
    const s = roomReducer(joined(), {
      type: "playback",
      playback: { status: "playing", assetId: "a1", skewMs: 2.5 },
    });
    expect(s.playback.status).toBe("playing");
    expect(s.playback.skewMs).toBe(2.5);
  });

  test("playback updates are ignored when not in a room", () => {
    const s = roomReducer(initialRoomState, {
      type: "playback",
      playback: { status: "playing", assetId: "a1", skewMs: null },
    });
    expect(s.playback.status).toBe("idle");
  });

  test("leaving or a closed room resets playback", () => {
    const playing = roomReducer(joined(), {
      type: "playback",
      playback: { status: "playing", assetId: "a1", skewMs: 1 },
    });
    expect(roomReducer(playing, { type: "left" }).playback.status).toBe("idle");
    expect(roomReducer(playing, { type: "closed", reason: "idle" }).playback.status).toBe("idle");
  });
});
