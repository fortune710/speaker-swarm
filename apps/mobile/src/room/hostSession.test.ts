/// <reference types="bun" />
import { describe, expect, test } from "bun:test";
import type { PresenceNode } from "@swarm/core/protocol";

import { sessionFromCreated } from "./hostSession";
import { initialRoomState, roomReducer } from "./roomReducer";

const created = {
  code: "ABCD",
  joinToken: "join-1",
  nodeId: "host-node",
  resumeToken: "resume-1",
  role: "host" as const,
};

const presence = (nodeId: string, role: PresenceNode["role"] = "node"): PresenceNode => ({
  nodeId,
  role,
  connected: true,
  lastSeenHostMs: 0,
});

describe("host session from room.created", () => {
  test("keeps the join token (needed for the QR link) and the resume token (needed to reconnect)", () => {
    expect(sessionFromCreated(created)).toEqual({
      code: "ABCD",
      nodeId: "host-node",
      role: "host",
      resumeToken: "resume-1",
      joinToken: "join-1",
    });
  });
});

describe("roomReducer: hosting", () => {
  test("hosted moves to joined as host with the join token on the session", () => {
    const connecting = roomReducer(initialRoomState, { type: "connecting" });
    const s = roomReducer(connecting, { type: "hosted", session: sessionFromCreated(created) });

    expect(s.status).toBe("joined");
    expect(s.session?.role).toBe("host");
    expect(s.session?.joinToken).toBe("join-1");
    expect(s.error).toBeUndefined();
    expect(s.notice).toBeUndefined();
  });

  test("a hosted room has no nodes until the server's presence update lands, then lists them", () => {
    let s = roomReducer(initialRoomState, { type: "hosted", session: sessionFromCreated(created) });
    expect(s.nodes).toEqual([]);
    expect(s.throwAllowed).toBe(false);

    s = roomReducer(s, { type: "presence", nodes: [presence("host-node", "host"), presence("n2")] });
    expect(s.nodes.map((n) => n.nodeId)).toEqual(["host-node", "n2"]);
  });

  test("closing a hosted room clears the session so a new room can be created", () => {
    let s = roomReducer(initialRoomState, { type: "hosted", session: sessionFromCreated(created) });
    s = roomReducer(s, { type: "left" });
    expect(s.status).toBe("idle");
    expect(s.session).toBeUndefined();
  });

  test("a resume after a dropped socket does not demote the host", () => {
    let s = roomReducer(initialRoomState, { type: "hosted", session: sessionFromCreated(created) });
    s = roomReducer(s, {
      type: "joined",
      session: { ...sessionFromCreated(created), resumeToken: "resume-2" },
      nodes: [presence("host-node", "host")],
      throwAllowed: true,
    });
    expect(s.session?.role).toBe("host");
    expect(s.session?.resumeToken).toBe("resume-2");
    expect(s.session?.joinToken).toBe("join-1");
  });
});
