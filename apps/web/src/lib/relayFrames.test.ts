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
});
