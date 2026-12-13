/// <reference types="bun" />
// Runs the mobile signaling + room logic against the real signaling server.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { ClockService } from "@swarm/core/clock";
import { PROTOCOL_VERSION, type AnyMessage, type ServerMessage } from "@swarm/core/protocol";

import { startServer, type SwarmServer } from "../../../server/src/index";
import { parseJoinInput, signalingUrlForOrigin } from "../lib/joinLink";
import { SignalingClient } from "../signaling/SignalingClient";
import { nowMs } from "./clock";
import { describeJoinError } from "./errors";
import { computeNodeHealth, initialRoomState, roomReducer, type RoomState } from "./roomReducer";

let server: SwarmServer;
const sockets: WebSocket[] = [];
const clients: SignalingClient[] = [];

beforeAll(async () => {
  server = await startServer({ port: 0, resumeGraceMs: 500, idleTimeoutMs: 60_000 });
});

afterAll(() => {
  for (const c of clients) c.close();
  for (const s of sockets) s.close();
  server.stop();
});

function waitFor<T extends AnyMessage>(
  ws: WebSocket,
  pred: (m: AnyMessage) => m is T,
  timeoutMs = 3000,
): Promise<T> {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error("timeout")), timeoutMs);
    const on = (ev: MessageEvent) => {
      const msg = JSON.parse(String(ev.data)) as AnyMessage;
      if (pred(msg)) {
        clearTimeout(t);
        ws.removeEventListener("message", on);
        resolve(msg);
      }
    };
    ws.addEventListener("message", on);
  });
}

async function createRoom() {
  const host = new WebSocket(`ws://127.0.0.1:${server.port}/ws`);
  sockets.push(host);
  await new Promise<void>((r) => host.addEventListener("open", () => r()));
  host.send(JSON.stringify({ v: PROTOCOL_VERSION, type: "room.create", displayName: "Host" }));
  const created = await waitFor(
    host,
    (m): m is Extract<AnyMessage, { type: "room.created" }> => m.type === "room.created",
  );
  return { host, created };
}

/** Feed server messages into the reducer the same way RoomProvider does. */
function trackRoom(client: SignalingClient) {
  let state: RoomState = initialRoomState;
  client.onMessage((m) => {
    const msg = m as ServerMessage;
    if (msg.type === "room.joined") {
      state = roomReducer(state, {
        type: "joined",
        session: {
          code: msg.code,
          nodeId: msg.nodeId,
          role: msg.role,
          resumeToken: msg.resumeToken,
        },
        nodes: msg.nodes,
        throwAllowed: msg.throwAllowed,
      });
    } else if (msg.type === "error") {
      state = roomReducer(state, { type: "failed", error: describeJoinError(msg.code, msg.message) });
    } else if (msg.type === "presence.update") {
      state = roomReducer(state, { type: "presence", nodes: msg.nodes });
    }
  });
  return () => state;
}

const until = async (cond: () => boolean, ms = 3000) => {
  const start = Date.now();
  while (!cond()) {
    if (Date.now() - start > ms) throw new Error("condition not met in time");
    await new Promise((r) => setTimeout(r, 10));
  }
};

describe("mobile node joins a web-hosted room", () => {
  test("joins by short code as a speaker node and sees the host", async () => {
    const { created } = await createRoom();
    const client = new SignalingClient({ url: `ws://127.0.0.1:${server.port}/ws` });
    clients.push(client);
    const room = trackRoom(client);

    await client.connect();
    client.send({ type: "room.join", code: created.code, joinToken: created.joinToken, displayName: "Pixel" });
    await until(() => room().status === "joined");

    expect(room().session?.role).toBe("node");
    expect(room().session?.code).toBe(created.code);
    expect(room().nodes.some((n) => n.role === "host")).toBe(true);
    expect(room().nodes.some((n) => n.nodeId === room().session?.nodeId)).toBe(true);
  });

  test("a scanned QR link joins in well under 5 seconds", async () => {
    const { created } = await createRoom();
    const link = `http://127.0.0.1:${server.port}/join?c=${created.code}&t=${created.joinToken}`;

    const started = performance.now();
    const target = parseJoinInput(link);
    expect(target).not.toBeNull();
    const client = new SignalingClient({ url: signalingUrlForOrigin(target!.origin!) });
    clients.push(client);
    const room = trackRoom(client);

    await client.connect();
    client.send({ type: "room.join", code: target!.code, joinToken: target!.joinToken });
    await until(() => room().status === "joined");

    expect(performance.now() - started).toBeLessThan(5000);
  });

  test("an unknown room code produces a friendly error", async () => {
    const client = new SignalingClient({ url: `ws://127.0.0.1:${server.port}/ws` });
    clients.push(client);
    const room = trackRoom(client);

    await client.connect();
    client.send({ type: "room.join", code: "ZZZZ" });
    await until(() => room().status === "error");

    expect(room().error).toBe("No room found for that code. Check the code and try again.");
  });

  test("the clock syncs with the server", async () => {
    const { created } = await createRoom();
    const client = new SignalingClient({ url: `ws://127.0.0.1:${server.port}/ws` });
    clients.push(client);
    await client.connect();
    client.send({ type: "room.join", code: created.code, joinToken: created.joinToken });

    let off: (() => void) | undefined;
    const clock = new ClockService({
      transport: {
        sendPing: (t0) => client.send({ type: "clock.ping", t0 }),
        onPong: (handler) => {
          off = client.onMessage((m) => {
            if (m.type === "clock.pong") handler({ t0: m.t0, t1: m.t1, t2: m.t2 });
          });
        },
        offPong: () => off?.(),
      },
      clock: { now: nowMs },
      burstIntervalMs: 20,
    });
    clock.start();
    await until(() => clock.quality().samples >= 3);
    clock.stop();

    const q = clock.quality();
    expect(q.medianRttMs).toBeLessThan(200);
    // Server and client share a machine here, so the offset is just clock-origin noise.
    expect(Number.isFinite(q.offsetMs)).toBe(true);
  });

  test("backgrounding the app is reported to the host as degraded health", async () => {
    const { host, created } = await createRoom();
    const client = new SignalingClient({ url: `ws://127.0.0.1:${server.port}/ws` });
    clients.push(client);
    const room = trackRoom(client);

    await client.connect();
    client.send({ type: "room.join", code: created.code, joinToken: created.joinToken });
    await until(() => room().status === "joined");

    const degraded = waitFor(
      host,
      (m): m is Extract<AnyMessage, { type: "presence.delta" }> =>
        m.type === "presence.delta" &&
        (m.updated ?? []).some((n) => n.nodeId === room().session?.nodeId && n.health === "degraded"),
    );
    client.send({ type: "node.health", ...computeNodeHealth({ visible: false, batteryLevel: 0.9 }) });
    await degraded;
  });

  test("a dropped connection resumes the same node slot", async () => {
    const { created } = await createRoom();
    const url = `ws://127.0.0.1:${server.port}/ws`;
    const first = new SignalingClient({ url });
    clients.push(first);
    const room = trackRoom(first);
    await first.connect();
    first.send({ type: "room.join", code: created.code, joinToken: created.joinToken });
    await until(() => room().status === "joined");
    const { nodeId, resumeToken } = room().session!;
    first.close();

    const second = new SignalingClient({ url });
    clients.push(second);
    const resumed = trackRoom(second);
    await second.connect();
    second.send({ type: "room.join", code: created.code, joinToken: created.joinToken, resumeToken });
    await until(() => resumed().status === "joined");

    expect(resumed().session?.nodeId).toBe(nodeId);
  });
});
