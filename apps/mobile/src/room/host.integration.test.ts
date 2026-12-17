/// <reference types="bun" />
// A phone creates a room against the real signaling server, shows an invite link, a second
// device joins from that link, and the host resumes after its socket drops.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { ServerMessage } from "@swarm/core/protocol";

import { startServer, type SwarmServer } from "../../../server/src/index";
import { buildJoinLink, parseJoinInput, signalingUrlForOrigin } from "../lib/joinLink";
import { SignalingClient } from "../signaling/SignalingClient";
import { sessionFromCreated } from "./hostSession";
import { initialRoomState, roomReducer, type RoomState } from "./roomReducer";

let server: SwarmServer;
const clients: SignalingClient[] = [];

beforeAll(async () => {
  server = await startServer({ port: 0, resumeGraceMs: 1500, idleTimeoutMs: 60_000 });
});
afterAll(() => {
  for (const c of clients) c.close();
  server.stop();
});

const until = async (cond: () => boolean, ms = 3000) => {
  const start = Date.now();
  while (!cond()) {
    if (Date.now() - start > ms) throw new Error("condition not met in time");
    await new Promise((r) => setTimeout(r, 10));
  }
};

/** Feeds server messages into the reducer the way RoomProvider will for a host. */
function track(client: SignalingClient) {
  let state: RoomState = initialRoomState;
  client.onMessage((m) => {
    const msg = m as ServerMessage;
    if (msg.type === "room.created") {
      state = roomReducer(state, { type: "hosted", session: sessionFromCreated(msg) });
    } else if (msg.type === "room.joined") {
      state = roomReducer(state, {
        type: "joined",
        session: {
          code: msg.code,
          nodeId: msg.nodeId,
          role: msg.role,
          resumeToken: msg.resumeToken,
          joinToken: state.session?.joinToken,
        },
        nodes: msg.nodes,
        throwAllowed: msg.throwAllowed,
      });
    } else if (msg.type === "presence.update") {
      state = roomReducer(state, { type: "presence", nodes: msg.nodes });
    } else if (msg.type === "presence.delta") {
      // A joining or leaving device arrives as a delta, same as RoomProvider handles it.
      state = roomReducer(state, {
        type: "presenceDelta",
        added: msg.added,
        updated: msg.updated,
        removed: msg.removed,
      });
    }
  });
  return () => state;
}

const origin = () => `http://127.0.0.1:${server.port}`;

async function newClient() {
  const c = new SignalingClient({ url: signalingUrlForOrigin(origin()) });
  clients.push(c);
  await c.connect();
  return c;
}

describe("mobile hosting against the real server", () => {
  test("room.create yields a hosted session with a QR link another device can join from", async () => {
    const host = await newClient();
    const hostState = track(host);
    host.send({ type: "room.create", displayName: "Pixel (host)" });
    await until(() => hostState().status === "joined");

    const session = hostState().session!;
    expect(session.role).toBe("host");
    expect(session.code).toHaveLength(4);
    expect(session.joinToken).toBeTruthy();
    await until(() => hostState().nodes.length === 1);

    const link = buildJoinLink({ origin: origin(), code: session.code, joinToken: session.joinToken });
    const target = parseJoinInput(link)!;
    expect(target.code).toBe(session.code);

    const node = await newClient();
    const nodeState = track(node);
    node.send({ type: "room.join", code: target.code, joinToken: target.joinToken, displayName: "iPhone" });
    await until(() => nodeState().status === "joined");

    expect(nodeState().session?.role).toBe("node");
    await until(() => hostState().nodes.length === 2);
  });

  test("a host whose socket drops resumes as host with the resume token", async () => {
    const host = await newClient();
    const hostState = track(host);
    host.send({ type: "room.create" });
    await until(() => hostState().status === "joined");
    const { code, joinToken, resumeToken } = hostState().session!;

    host.forceReconnect();
    await until(() => host.connected);
    host.send({ type: "room.join", code, joinToken, resumeToken });
    await until(() => hostState().session?.resumeToken !== resumeToken);

    expect(hostState().session?.role).toBe("host");
    expect(hostState().session?.code).toBe(code);
    expect(hostState().session?.joinToken).toBe(joinToken);
  });
});
