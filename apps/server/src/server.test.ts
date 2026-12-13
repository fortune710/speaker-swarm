import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { PROTOCOL_VERSION, type AnyMessage } from "@swarm/core";
import { startServer, type SwarmServer } from "./index";

function waitFor(
  ws: WebSocket,
  pred: (msg: AnyMessage) => boolean,
  timeoutMs = 2000,
): Promise<AnyMessage> {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error("timeout")), timeoutMs);
    const onMessage = (ev: MessageEvent) => {
      const msg = JSON.parse(String(ev.data)) as AnyMessage;
      if (pred(msg)) {
        clearTimeout(t);
        ws.removeEventListener("message", onMessage);
        resolve(msg);
      }
    };
    ws.addEventListener("message", onMessage);
  });
}

describe("signaling server integration", () => {
  let server: SwarmServer;
  let base: string;

  beforeAll(async () => {
    server = await startServer({ port: 0, resumeGraceMs: 500, idleTimeoutMs: 60_000 });
    base = `ws://127.0.0.1:${server.port}/ws`;
  });

  afterAll(() => {
    server.stop();
  });

  test("healthz", async () => {
    const res = await fetch(`http://127.0.0.1:${server.port}/healthz`);
    expect(res.ok).toBe(true);
    const body = (await res.json()) as { ok: boolean };
    expect(body.ok).toBe(true);
  });

  test("create + join presence <500ms + SDP/ICE relay", async () => {
    const host = new WebSocket(base);
    await new Promise<void>((r) => host.addEventListener("open", () => r()));
    host.send(JSON.stringify({ v: PROTOCOL_VERSION, type: "room.create" }));
    const created = (await waitFor(host, (m) => m.type === "room.created")) as Extract<
      AnyMessage,
      { type: "room.created" }
    >;
    expect(created.code).toHaveLength(4);

    const node = new WebSocket(base);
    await new Promise<void>((r) => node.addEventListener("open", () => r()));
    const t0 = performance.now();
    // Listen before sending: presence.delta can reach the host before room.joined
    // reaches the node, and a listener attached afterwards would miss it.
    const joinedP = waitFor(node, (m) => m.type === "room.joined");
    const deltaP = waitFor(host, (m) => m.type === "presence.delta");
    node.send(
      JSON.stringify({
        v: PROTOCOL_VERSION,
        type: "room.join",
        code: created.code,
        joinToken: created.joinToken,
      }),
    );
    const joined = await joinedP;
    expect(joined.type).toBe("room.joined");
    const delta = await deltaP;
    const elapsed = performance.now() - t0;
    expect(elapsed).toBeLessThan(500);
    expect(delta.type).toBe("presence.delta");

    // SDP/ICE relay
    const nodeId = (joined as { nodeId: string }).nodeId;
    host.send(
      JSON.stringify({
        v: PROTOCOL_VERSION,
        type: "rtc.offer",
        to: nodeId,
        sdp: "v=0",
      }),
    );
    const offer = await waitFor(node, (m) => m.type === "rtc.offer");
    expect(offer.type).toBe("rtc.offer");
    node.send(
      JSON.stringify({
        v: PROTOCOL_VERSION,
        type: "rtc.ice",
        to: (created as { nodeId: string }).nodeId,
        candidate: "candidate:1",
      }),
    );
    const ice = await waitFor(host, (m) => m.type === "rtc.ice");
    expect(ice.type).toBe("rtc.ice");

    host.close();
    node.close();
  });

  test("reconnect preserves nodeId and role within grace", async () => {
    const host = new WebSocket(base);
    await new Promise<void>((r) => host.addEventListener("open", () => r()));
    host.send(JSON.stringify({ v: PROTOCOL_VERSION, type: "room.create" }));
    const created = (await waitFor(host, (m) => m.type === "room.created")) as {
      type: "room.created";
      code: string;
      joinToken: string;
      nodeId: string;
      resumeToken: string;
    };

    const node = new WebSocket(base);
    await new Promise<void>((r) => node.addEventListener("open", () => r()));
    node.send(
      JSON.stringify({
        v: PROTOCOL_VERSION,
        type: "room.join",
        code: created.code,
        joinToken: created.joinToken,
      }),
    );
    const joined = (await waitFor(node, (m) => m.type === "room.joined")) as {
      nodeId: string;
      resumeToken: string;
      role: string;
    };
    const oldId = joined.nodeId;
    const resume = joined.resumeToken;
    node.close();

    await Bun.sleep(50);
    const node2 = new WebSocket(base);
    await new Promise<void>((r) => node2.addEventListener("open", () => r()));
    node2.send(
      JSON.stringify({
        v: PROTOCOL_VERSION,
        type: "room.join",
        code: created.code,
        resumeToken: resume,
      }),
    );
    const rejoined = (await waitFor(node2, (m) => m.type === "room.joined")) as {
      nodeId: string;
      role: string;
    };
    expect(rejoined.nodeId).toBe(oldId);
    expect(rejoined.role).toBe("node");
    host.close();
    node2.close();
  });

  test("expired code returns ROOM_EXPIRED", async () => {
    const host = new WebSocket(base);
    await new Promise<void>((r) => host.addEventListener("open", () => r()));
    host.send(JSON.stringify({ v: PROTOCOL_VERSION, type: "room.create" }));
    const created = (await waitFor(host, (m) => m.type === "room.created")) as {
      code: string;
    };
    await server.registry.close(created.code, "explicit");
    host.close();

    const node = new WebSocket(base);
    await new Promise<void>((r) => node.addEventListener("open", () => r()));
    node.send(
      JSON.stringify({ v: PROTOCOL_VERSION, type: "room.join", code: created.code }),
    );
    const err = (await waitFor(node, (m) => m.type === "error")) as {
      code: string;
    };
    expect(err.code).toBe("ROOM_EXPIRED");
    node.close();
  });

  test("role promote/demote + forged control rejected", async () => {
    const host = new WebSocket(base);
    await new Promise<void>((r) => host.addEventListener("open", () => r()));
    host.send(JSON.stringify({ v: PROTOCOL_VERSION, type: "room.create" }));
    const created = (await waitFor(host, (m) => m.type === "room.created")) as {
      code: string;
      joinToken: string;
      nodeId: string;
    };

    const node = new WebSocket(base);
    await new Promise<void>((r) => node.addEventListener("open", () => r()));
    node.send(
      JSON.stringify({
        v: PROTOCOL_VERSION,
        type: "room.join",
        code: created.code,
        joinToken: created.joinToken,
      }),
    );
    const joined = (await waitFor(node, (m) => m.type === "room.joined")) as {
      nodeId: string;
    };

    const ctrl = new WebSocket(base);
    await new Promise<void>((r) => ctrl.addEventListener("open", () => r()));
    ctrl.send(
      JSON.stringify({
        v: PROTOCOL_VERSION,
        type: "room.join",
        code: created.code,
        joinToken: created.joinToken,
      }),
    );
    const ctrlJoined = (await waitFor(ctrl, (m) => m.type === "room.joined")) as {
      nodeId: string;
    };

    host.send(
      JSON.stringify({
        v: PROTOCOL_VERSION,
        type: "role.set",
        nodeId: ctrlJoined.nodeId,
        role: "controller",
      }),
    );
    const promoted = await waitFor(
      ctrl,
      (m) =>
        m.type === "presence.delta" &&
        !!m.updated?.some((u) => u.nodeId === ctrlJoined.nodeId && u.role === "controller"),
      1000,
    );
    expect(promoted.type).toBe("presence.delta");

    // Forged transport.play from node → FORBIDDEN
    node.send(
      JSON.stringify({
        v: PROTOCOL_VERSION,
        type: "transport.play",
        assetId: "x",
        hostTimeMs: 1,
        positionMs: 0,
      }),
    );
    const forbidden = (await waitFor(node, (m) => m.type === "error")) as {
      code: string;
    };
    expect(forbidden.code).toBe("FORBIDDEN");

    // Controller also forbidden for host-only controls
    ctrl.send(
      JSON.stringify({
        v: PROTOCOL_VERSION,
        type: "calib.start",
        sessionId: "s",
        schedule: [],
        chirpSpec: {
          kind: "log_sweep",
          f0: 2000,
          f1: 10000,
          durationMs: 300,
          fadeMs: 5,
          amplitude: 0.8,
        },
        reps: 1,
      }),
    );
    const forbidden2 = (await waitFor(ctrl, (m) => m.type === "error")) as {
      code: string;
    };
    expect(forbidden2.code).toBe("FORBIDDEN");

    host.send(
      JSON.stringify({
        v: PROTOCOL_VERSION,
        type: "role.set",
        nodeId: ctrlJoined.nodeId,
        role: "node",
      }),
    );
    await waitFor(
      ctrl,
      (m) =>
        m.type === "presence.delta" &&
        !!m.updated?.some((u) => u.nodeId === ctrlJoined.nodeId && u.role === "node"),
      1000,
    );

    void joined;
    host.close();
    node.close();
    ctrl.close();
  });
});
