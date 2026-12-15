/* eslint-disable @typescript-eslint/no-explicit-any -- loosely typed wire messages in a test */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { PROTOCOL_VERSION, type AnyMessage } from "@swarm/core";
import { startServer, type SwarmServer } from "./index";

type Msg = AnyMessage & Record<string, any>;

function open(url: string): Promise<WebSocket> {
  return new Promise((resolve) => {
    const ws = new WebSocket(url);
    ws.addEventListener("open", () => resolve(ws));
  });
}

function waitFor(ws: WebSocket, pred: (m: Msg) => boolean, timeoutMs = 2000): Promise<Msg> {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error("timeout")), timeoutMs);
    const on = (ev: MessageEvent) => {
      const m = JSON.parse(String(ev.data)) as Msg;
      if (pred(m)) {
        clearTimeout(t);
        ws.removeEventListener("message", on);
        resolve(m);
      }
    };
    ws.addEventListener("message", on);
  });
}

const send = (ws: WebSocket, m: Record<string, unknown>) =>
  ws.send(JSON.stringify({ v: PROTOCOL_VERSION, ...m }));

describe("virtual Bluetooth speaker endpoints", () => {
  let server: SwarmServer;
  let base: string;

  beforeAll(async () => {
    server = await startServer({ port: 0, resumeGraceMs: 500, idleTimeoutMs: 60_000 });
    base = `ws://127.0.0.1:${server.port}/ws`;
  });
  afterAll(() => server.stop());

  async function room() {
    const host = await open(base);
    const createdP = waitFor(host, (m) => m.type === "room.created");
    send(host, { type: "room.create" });
    const created = await createdP;
    const join = async () => {
      const node = await open(base);
      const joinedP = waitFor(node, (m) => m.type === "room.joined");
      send(node, { type: "room.join", code: created.code, joinToken: created.joinToken });
      return { node, joined: await joinedP };
    };
    return { host, created, join };
  }

  const add = { type: "endpoint.add", endpointId: "JBL Flip 6", displayName: "JBL Flip 6", speakerType: "bluetooth_speaker" };

  test("the host adds a speaker and everyone hears it join the room as a node", async () => {
    const { host, join } = await room();
    const { node } = await join();
    const hostSees = waitFor(host, (m) => m.type === "presence.delta" && !!m.added?.some((n: any) => n.nodeId === "ep:JBL Flip 6"));
    const nodeSees = waitFor(node, (m) => m.type === "presence.delta" && !!m.added?.some((n: any) => n.nodeId === "ep:JBL Flip 6"));
    send(host, add);
    const added = (await hostSees).added.find((n: any) => n.nodeId === "ep:JBL Flip 6");
    await nodeSees;
    expect(added).toMatchObject({
      role: "node",
      connected: true,
      virtual: true,
      speakerType: "bluetooth_speaker",
      displayName: "JBL Flip 6",
    });
    host.close();
    node.close();
  });

  test("a device that joins later is told about the speaker", async () => {
    const { host, join } = await room();
    const first = await join();
    const added = waitFor(host, (m) => m.type === "presence.delta" && !!m.added?.length && m.added[0]?.virtual === true);
    send(host, add);
    await added;
    const late = await join();
    expect(late.joined.nodes.some((n: any) => n.nodeId === "ep:JBL Flip 6" && n.virtual)).toBe(true);
    host.close();
    first.node.close();
    late.node.close();
  });

  test("removing a speaker tells everyone", async () => {
    const { host, join } = await room();
    const { node } = await join();
    send(host, add);
    await waitFor(node, (m) => m.type === "presence.delta" && !!m.added?.some((n: any) => n.virtual));
    const gone = waitFor(node, (m) => m.type === "presence.delta" && !!m.removed?.includes("ep:JBL Flip 6"));
    send(host, { type: "endpoint.remove", endpointId: "JBL Flip 6" });
    await gone;
    host.close();
    node.close();
  });

  test("adding the same speaker twice does not duplicate it", async () => {
    const { host, join } = await room();
    const { node } = await join();
    send(host, add);
    await waitFor(node, (m) => m.type === "presence.delta" && !!m.added?.some((n: any) => n.virtual));
    send(host, add);
    send(host, { type: "ping" });
    await waitFor(host, (m) => m.type === "pong");
    const late = await join();
    expect(late.joined.nodes.filter((n: any) => n.nodeId === "ep:JBL Flip 6")).toHaveLength(1);
    host.close();
    node.close();
    late.node.close();
  });

  test("only the host may add or remove speakers", async () => {
    const { host, join } = await room();
    const { node } = await join();
    const err = waitFor(node, (m) => m.type === "error");
    send(node, add);
    expect((await err).code).toBe("FORBIDDEN");
    const err2 = waitFor(node, (m) => m.type === "error");
    send(node, { type: "endpoint.remove", endpointId: "JBL Flip 6" });
    expect((await err2).code).toBe("FORBIDDEN");
    host.close();
    node.close();
  });

  test("a room holds at most 8 speakers", async () => {
    const { host } = await room();
    for (let i = 0; i < 8; i++) {
      send(host, { ...add, endpointId: `spk${i}`, displayName: `spk${i}` });
    }
    const err = waitFor(host, (m) => m.type === "error");
    send(host, { ...add, endpointId: "one-too-many", displayName: "x" });
    expect((await err).code).toBe("BAD_MESSAGE");
    host.close();
  });

  test("a mic node's report about a speaker sets that speaker's delay, from the closest mic", async () => {
    const { host, join } = await room();
    const a = await join();
    const b = await join();
    send(host, add);
    await waitFor(a.node, (m) => m.type === "presence.delta" && !!m.added?.some((n: any) => n.virtual));
    send(host, { type: "calib.prepare", sessionId: "s1" });
    await waitFor(a.node, (m) => m.type === "calib.prepare");
    const latency = waitFor(
      host,
      (m) =>
        m.type === "latency.state" &&
        m.nodes?.some((n: any) => n.nodeId === "ep:JBL Flip 6" && n.measuredOutputLatencyMs === 180),
    );
    // b is farther away (190 ms); a is closest (180 ms); a low-confidence echo (50 ms) is ignored.
    send(b.node, {
      type: "calib.report",
      sessionId: "s1",
      measurements: [{ emitterNodeId: "ep:JBL Flip 6", rep: 0, toaHostMs: 1190, tdoaMs: 190, confidence: 0.9 }],
    });
    send(a.node, {
      type: "calib.report",
      sessionId: "s1",
      measurements: [
        { emitterNodeId: "ep:JBL Flip 6", rep: 0, toaHostMs: 1180, tdoaMs: 180, confidence: 0.9 },
        { emitterNodeId: "ep:JBL Flip 6", rep: 1, toaHostMs: 1050, tdoaMs: 50, confidence: 0.1 },
      ],
    });
    await latency;
    host.close();
    a.node.close();
    b.node.close();
  });

  test("a calibrated speaker appears on the map", async () => {
    const { host, join } = await room();
    const a = await join();
    send(host, add);
    await waitFor(a.node, (m) => m.type === "presence.delta" && !!m.added?.some((n: any) => n.virtual));
    send(host, { type: "calib.prepare", sessionId: "s2" });
    await waitFor(a.node, (m) => m.type === "calib.prepare");
    const layout = waitFor(host, (m) => m.type === "layout.update" && m.nodes.some((n: any) => n.nodeId === "ep:JBL Flip 6"));
    send(a.node, {
      type: "calib.report",
      sessionId: "s2",
      measurements: [{ emitterNodeId: "ep:JBL Flip 6", rep: 0, toaHostMs: 1180, tdoaMs: 180, confidence: 0.9 }],
    });
    await layout;
    host.close();
    a.node.close();
  });

  test("an unrelated solve keeps the measurement stamp, a new report gets a new one", async () => {
    const { host, join } = await room();
    const a = await join();
    send(host, add);
    send(host, { ...add, endpointId: "other", displayName: "other" });
    await waitFor(a.node, (m) => m.type === "presence.delta" && !!m.added?.some((n: any) => n.nodeId === "ep:other"));
    send(host, { type: "calib.prepare", sessionId: "s3" });
    await waitFor(a.node, (m) => m.type === "calib.prepare");
    const stampOf = (m: Msg) => m.nodes.find((n: any) => n.nodeId === "ep:JBL Flip 6")?.calibratedAtHostMs;
    const first = waitFor(host, (m) => m.type === "latency.state" && stampOf(m) !== undefined);
    const report = {
      type: "calib.report",
      sessionId: "s3",
      measurements: [{ emitterNodeId: "ep:JBL Flip 6", rep: 0, toaHostMs: 1180, tdoaMs: 180, confidence: 0.9 }],
    };
    send(a.node, report);
    const s1 = stampOf(await first);
    await new Promise((r) => setTimeout(r, 15));

    // Removing another speaker re-solves the room, but nothing about this speaker was measured again.
    const after = waitFor(host, (m) => m.type === "latency.state" && stampOf(m) !== undefined, 600).catch(() => null);
    send(host, { type: "endpoint.remove", endpointId: "other" });
    const unrelated = await after;
    if (unrelated) expect(stampOf(unrelated)).toBe(s1);

    // The same numbers measured again are still a new measurement.
    const again = waitFor(host, (m) => m.type === "latency.state" && stampOf(m) !== undefined && stampOf(m) !== s1);
    send(a.node, report);
    expect(stampOf(await again)).toBeGreaterThan(s1);
    host.close();
    a.node.close();
  });
});
