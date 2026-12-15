import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { PROTOCOL_VERSION, type AnyMessage } from "@swarm/core";
import { startServer, type SwarmServer } from "./index";

type Msg = AnyMessage & Record<string, unknown>;

function open(url: string): Promise<WebSocket> {
  return new Promise((resolve) => {
    const ws = new WebSocket(url);
    ws.addEventListener("open", () => resolve(ws));
  });
}

function next(ws: WebSocket, pred: (m: Msg) => boolean, ms = 2000): Promise<Msg> {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error("timeout")), ms);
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

describe("per-device controls (DEF-230)", () => {
  let server: SwarmServer;
  let base: string;

  beforeAll(async () => {
    server = await startServer({ port: 0, resumeGraceMs: 500, idleTimeoutMs: 60_000 });
    base = `ws://127.0.0.1:${server.port}/ws`;
  });
  afterAll(() => server.stop());

  async function room(nodeCount = 2) {
    const host = await open(base);
    send(host, { type: "room.create" });
    const created = await next(host, (m) => m.type === "room.created");
    const nodes: Array<{ ws: WebSocket; nodeId: string }> = [];
    for (let i = 0; i < nodeCount; i++) {
      const ws = await open(base);
      const joined = next(ws, (m) => m.type === "room.joined");
      send(ws, {
        type: "room.join",
        code: created.code,
        joinToken: created.joinToken,
        displayName: `Phone ${i}`,
        speakerType: i === 0 ? "laptop" : undefined,
      });
      nodes.push({ ws, nodeId: (await joined).nodeId as string });
    }
    return { host, hostId: created.nodeId as string, code: created.code as string, nodes };
  }

  test("a joining device's speaker-type guess shows up in presence", async () => {
    const r = await room(1);
    const ws = await open(base);
    const joined = next(ws, (m) => m.type === "room.joined");
    send(ws, { type: "room.join", code: r.code, speakerType: "tablet" });
    const nodes = (await joined).nodes as Array<{ nodeId: string; speakerType?: string }>;
    expect(nodes.find((n) => n.nodeId === r.nodes[0]!.nodeId)?.speakerType).toBe("laptop");
    ws.close();
  });

  test("mute from the host reaches every client in under 200 ms", async () => {
    const r = await room(2);
    const target = r.nodes[0]!;
    // Ignore the catch-up snapshot a joiner receives; wait for the one that carries the mute.
    const muted = (m: Msg) =>
      m.type === "device.state" &&
      (m.devices as Array<{ nodeId: string; muted: boolean }>).some(
        (d) => d.nodeId === target.nodeId && d.muted,
      );
    const heard = [r.nodes[0]!.ws, r.nodes[1]!.ws, r.host].map((w) => next(w, muted));
    const t0 = performance.now();
    send(r.host, { type: "device.set", nodeId: target.nodeId, muted: true });
    const states = await Promise.all(heard);
    expect(performance.now() - t0).toBeLessThan(200);
    for (const s of states) {
      const d = (s.devices as Array<{ nodeId: string; muted: boolean }>).find(
        (x) => x.nodeId === target.nodeId,
      );
      expect(d?.muted).toBe(true);
    }
  });

  test("solo marks the device and the others are not soloed", async () => {
    const r = await room(2);
    const state = next(
      r.host,
      (m) =>
        m.type === "device.state" &&
        (m.devices as Array<{ solo: boolean }>).some((d) => d.solo),
    );
    send(r.host, { type: "device.set", nodeId: r.nodes[1]!.nodeId, solo: true });
    const devices = (await state).devices as Array<{ nodeId: string; solo: boolean }>;
    expect(devices.find((d) => d.nodeId === r.nodes[1]!.nodeId)?.solo).toBe(true);
    expect(devices.find((d) => d.nodeId === r.nodes[0]!.nodeId)?.solo).toBe(false);
  });

  test("rename and speaker type show up in presence", async () => {
    const r = await room(1);
    const delta = next(
      r.nodes[0]!.ws,
      (m) =>
        m.type === "presence.delta" &&
        ((m.updated as Array<{ displayName?: string }> | undefined)?.some(
          (n) => n.displayName === "Kitchen",
        ) ?? false),
    );
    send(r.host, {
      type: "device.set",
      nodeId: r.nodes[0]!.nodeId,
      displayName: "Kitchen",
      speakerType: "bluetooth_speaker",
    });
    const updated = (await delta).updated as Array<{ nodeId: string; speakerType?: string }>;
    expect(updated.find((n) => n.nodeId === r.nodes[0]!.nodeId)?.speakerType).toBe("bluetooth_speaker");
  });

  test("a node cannot change another device's settings", async () => {
    const r = await room(2);
    const err = next(r.nodes[0]!.ws, (m) => m.type === "error");
    send(r.nodes[0]!.ws, { type: "device.set", nodeId: r.nodes[1]!.nodeId, muted: true });
    expect((await err).code).toBe("FORBIDDEN");
  });

  test("an unknown device is rejected", async () => {
    const r = await room(1);
    const err = next(r.host, (m) => m.type === "error");
    send(r.host, { type: "device.set", nodeId: "nobody", muted: true });
    expect((await err).code).toBe("BAD_MESSAGE");
  });

  test("a late joiner is told the current device settings", async () => {
    const r = await room(1);
    const applied = next(
      r.host,
      (m) =>
        m.type === "device.state" &&
        (m.devices as Array<{ muted: boolean }>).some((d) => d.muted),
    );
    send(r.host, { type: "device.set", nodeId: r.nodes[0]!.nodeId, muted: true });
    await applied;
    const late = await open(base);
    const state = next(late, (m) => m.type === "device.state");
    send(late, { type: "room.join", code: r.code });
    const devices = (await state).devices as Array<{ nodeId: string; muted: boolean }>;
    expect(devices.find((d) => d.nodeId === r.nodes[0]!.nodeId)?.muted).toBe(true);
  });
});

describe("Match volumes (DEF-230)", () => {
  let server: SwarmServer;
  let base: string;
  beforeAll(async () => {
    server = await startServer({ port: 0, resumeGraceMs: 500, idleTimeoutMs: 60_000 });
    base = `ws://127.0.0.1:${server.port}/ws`;
  });
  afterAll(() => server.stop());

  const POS = [
    { x: 0, y: 0 },
    { x: 3, y: 0 },
    { x: 0, y: 4 },
  ];
  const SOURCE_DB = [6, 0, 0]; // the first speaker is 6 dB louder than the others

  async function calibratedRoom() {
    const host = await open(base);
    send(host, { type: "room.create" });
    const created = await next(host, (m) => m.type === "room.created");
    const nodes: Array<{ ws: WebSocket; nodeId: string }> = [];
    for (let i = 0; i < 3; i++) {
      const ws = await open(base);
      const joined = next(ws, (m) => m.type === "room.joined");
      send(ws, { type: "room.join", code: created.code, joinToken: created.joinToken });
      nodes.push({ ws, nodeId: (await joined).nodeId as string });
    }
    nodes.forEach((n, i) => send(host, { type: "layout.override", nodeId: n.nodeId, position: POS[i] }));
    send(host, { type: "calib.prepare", sessionId: "s1" });
    await next(nodes[0]!.ws, (m) => m.type === "calib.prepare");
    nodes.forEach((rcv, ri) => {
      const measurements = nodes
        .map((emit, ei) => ({ emit, ei }))
        .filter(({ ei }) => ei !== ri)
        .map(({ emit, ei }) => {
          const d = Math.hypot(POS[ei]!.x - POS[ri]!.x, POS[ei]!.y - POS[ri]!.y);
          return {
            emitterNodeId: emit.nodeId,
            rep: 0,
            toaHostMs: 1,
            tdoaMs: (d / 343) * 1000,
            confidence: 0.9,
            levelDb: SOURCE_DB[ei]! - 20 * Math.log10(d),
          };
        });
      send(rcv.ws, { type: "calib.report", sessionId: "s1", measurements });
    });
    await new Promise((r) => setTimeout(r, 150));
    return { host, nodes };
  }

  test("turns the loud speaker down to match the quiet ones", async () => {
    const r = await calibratedRoom();
    const state = next(
      r.host,
      (m) =>
        m.type === "device.state" &&
        (m.devices as Array<{ levelGain: number }>).some((d) => d.levelGain < 0.99),
    );
    send(r.host, { type: "device.normalize" });
    const devices = (await state).devices as Array<{ nodeId: string; levelGain: number }>;
    const gain = (i: number) => devices.find((d) => d.nodeId === r.nodes[i]!.nodeId)!.levelGain;
    expect(gain(0)).toBeGreaterThan(0.45);
    expect(gain(0)).toBeLessThan(0.56);
    expect(gain(1)).toBeGreaterThan(0.98);
    expect(gain(2)).toBeGreaterThan(0.98);
  });

  test("without a calibration there is nothing to match", async () => {
    const host = await open(base);
    send(host, { type: "room.create" });
    await next(host, (m) => m.type === "room.created");
    const err = next(host, (m) => m.type === "error");
    send(host, { type: "device.normalize" });
    expect((await err).code).toBe("BAD_MESSAGE");
  });

  test("only the host can ask for it", async () => {
    const r = await calibratedRoom();
    const err = next(r.nodes[0]!.ws, (m) => m.type === "error");
    send(r.nodes[0]!.ws, { type: "device.normalize" });
    expect((await err).code).toBe("FORBIDDEN");
  });
});
