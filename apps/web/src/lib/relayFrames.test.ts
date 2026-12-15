import { describe, expect, test } from "bun:test";
import { safeParseMessage } from "@swarm/core";

// Frames as the LAN relay sends them. The client silently drops any frame the
// schema rejects, which left the host on "Creating…" forever when the relay
// sent `"id": null` and `"displayName": null`.
const created = { v: 1, type: "room.created", code: "9QQP", joinToken: "j", nodeId: "n", resumeToken: "r", role: "host" };
const presence = {
  v: 1,
  type: "presence.update",
  nodes: [{ nodeId: "n", role: "host", connected: true, lastSeenHostMs: 0, throwAllowed: false, health: "ok" }],
};

describe("relay frame contract", () => {
  test("a room.created without id is accepted", () => {
    expect(safeParseMessage(created).success).toBe(true);
  });
  test("presence without displayName is accepted", () => {
    expect(safeParseMessage(presence).success).toBe(true);
  });
  test("null optionals are rejected, so the relay must omit them", () => {
    expect(safeParseMessage({ ...created, id: null }).success).toBe(false);
    const withNull = { ...presence, nodes: [{ ...presence.nodes[0], displayName: null }] };
    expect(safeParseMessage(withNull).success).toBe(false);
  });

  test("the stream frames the relay replays to a late joiner are valid", () => {
    const start = { v: 1, type: "stream.start", streamId: "s1", sourceKind: "browser-tab", codec: "pcm", playoutDelayMs: 300, from: "h" };
    const config = { v: 1, type: "stream.config", streamId: "s1", playoutDelayMs: 180, from: "h" };
    expect(safeParseMessage(start).success).toBe(true);
    expect(safeParseMessage(config).success).toBe(true);
    // The old fixtures: wrong codec name, no sourceKind, no playoutDelayMs.
    expect(safeParseMessage({ v: 1, type: "stream.start", streamId: "s1", codec: "pcm16" }).success).toBe(false);
    expect(safeParseMessage({ v: 1, type: "stream.config", streamId: "s1", delayMs: 120 }).success).toBe(false);
  });
});
