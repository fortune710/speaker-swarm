import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { PROTOCOL_VERSION, type AnyMessage } from "@swarm/core";
import { startServer, type SwarmServer } from "./index";

type Msg = AnyMessage & Record<string, unknown>;
type Pt = { x: number; y: number };
const open = (url: string) =>
  new Promise<WebSocket>((resolve) => {
    const ws = new WebSocket(url);
    ws.addEventListener("open", () => resolve(ws));
  });
/** Every message a socket receives, so tests can also assert what did NOT arrive. */
function inbox(ws: WebSocket) {
  const all: Msg[] = [];
  ws.addEventListener("message", (ev) => all.push(JSON.parse(String(ev.data)) as Msg));
  return all;
}
async function until<T>(fn: () => T | undefined, ms = 4000): Promise<T> {
  const t0 = Date.now();
  for (;;) {
    const v = fn();
    if (v !== undefined) return v;
    if (Date.now() - t0 > ms) throw new Error("timeout");
    await new Promise((r) => setTimeout(r, 10));
  }
}
const send = (ws: WebSocket, m: Record<string, unknown>) =>
  ws.send(JSON.stringify({ v: PROTOCOL_VERSION, ...m }));
const dist = (a: Pt, b: Pt) => Math.hypot(a.x - b.x, a.y - b.y);
const OUTPUT_LATENCY_MS = 40;
const ms = (m: number) => (m / 343.2) * 1000;

describe("quick re-calibration of one device (DEF-231)", () => {
  let server: SwarmServer;
  let base: string;
  beforeAll(async () => {
    server = await startServer({ port: 0, resumeGraceMs: 500, idleTimeoutMs: 60_000 });
    base = `ws://127.0.0.1:${server.port}/ws`;
  });
  afterAll(() => server.stop());

  async function setup(anchorCount = 3) {
    const host = await open(base);
    const hostIn = inbox(host);
    send(host, { type: "room.create" });
    const created = await until(() => hostIn.find((m) => m.type === "room.created"));
    const guests: Array<{ ws: WebSocket; in: Msg[]; nodeId: string }> = [];
    for (let i = 0; i < anchorCount + 2; i++) {
      const ws = await open(base);
      const msgs = inbox(ws);
      send(ws, { type: "room.join", code: created.code, joinToken: created.joinToken });
      const joined = await until(() => msgs.find((m) => m.type === "room.joined"));
      guests.push({ ws, in: msgs, nodeId: joined.nodeId as string });
    }
    const anchorPos: Pt[] = [
      { x: 0, y: 0 },
      { x: 4, y: 0 },
      { x: 4, y: 3 },
    ].slice(0, anchorCount);
    const anchors = guests.slice(0, anchorCount);
    anchors.forEach((a, i) => send(host, { type: "layout.override", nodeId: a.nodeId, position: anchorPos[i] }));
    const bystander = guests[anchorCount]!;
    send(host, { type: "layout.override", nodeId: bystander.nodeId, position: { x: 0, y: 3 } });
    const target = guests[anchorCount + 1]!;
    // the layout settles before the single calibration starts
    await until(() => (hostIn.filter((m) => m.type === "layout.update").length >= anchorCount + 1 ? true : undefined));
    return { host, hostIn, anchors, anchorPos, bystander, target };
  }

  test("only the new device and up to three anchors are asked to take part", async () => {
    const { host, anchors, bystander, target } = await setup();
    send(host, { type: "calib.single", nodeId: target.nodeId });
    for (const p of [target, ...anchors]) {
      await until(() => p.in.find((m) => m.type === "calib.prepare"));
    }
    await new Promise((r) => setTimeout(r, 400));
    expect(bystander.in.some((m) => String(m.type).startsWith("calib."))).toBe(false);
  });

  test("it places the new device and leaves every other speaker exactly where it was", async () => {
    const { host, hostIn, anchors, anchorPos, bystander, target } = await setup();
    const truth: Pt = { x: 1.6, y: 1.1 };
    const before = (hostIn.filter((m) => m.type === "layout.update").pop()!.nodes as Array<{ nodeId: string; position: Pt }>)
      .filter((n) => n.nodeId !== target.nodeId);

    send(host, { type: "calib.single", nodeId: target.nodeId });
    const sessionId = (await until(() => target.in.find((m) => m.type === "calib.prepare"))).sessionId as string;
    for (const p of [target, ...anchors]) send(p.ws, { type: "calib.ready", sessionId, mic: "ok" });

    const start = await until(() => target.in.find((m) => m.type === "calib.start"));
    const schedule = start.schedule as Array<{ nodeId: string; hostTimeMs: number }>;
    expect(new Set(schedule.map((s) => s.nodeId))).toEqual(new Set([target.nodeId]));
    const span = schedule[schedule.length - 1]!.hostTimeMs - schedule[0]!.hostTimeMs;
    expect(span).toBeLessThan(2000);
    await until(() => anchors[0]!.in.find((m) => m.type === "calib.start"));
    expect(bystander.in.some((m) => m.type === "calib.start")).toBe(false);

    const meas = (tdoa: number) => [
      { emitterNodeId: target.nodeId, rep: 0, toaHostMs: 1, tdoaMs: tdoa, confidence: 0.9 },
      { emitterNodeId: target.nodeId, rep: 1, toaHostMs: 1, tdoaMs: tdoa, confidence: 0.9 },
    ];
    send(target.ws, { type: "calib.report", sessionId, measurements: meas(OUTPUT_LATENCY_MS) });
    anchors.forEach((a, i) =>
      send(a.ws, {
        type: "calib.report",
        sessionId,
        measurements: meas(OUTPUT_LATENCY_MS + ms(dist(anchorPos[i]!, truth))),
      }),
    );

    const placed = await until(() => {
      const u = hostIn.filter((m) => m.type === "layout.update").pop();
      const nodes = u?.nodes as Array<{ nodeId: string; position: Pt; calibrated: boolean }> | undefined;
      const me = nodes?.find((n) => n.nodeId === target.nodeId);
      return me && me.calibrated ? nodes : undefined;
    });
    const me = placed.find((n) => n.nodeId === target.nodeId)!;
    expect(dist(me.position, truth)).toBeLessThan(0.5);
    for (const b of before) {
      const now = placed.find((n) => n.nodeId === b.nodeId)!;
      expect(now.position).toEqual(b.position);
    }
    expect(placed.some((n) => n.nodeId === bystander.nodeId)).toBe(true);
  });

  test("a trim-only latency entry is not a measured latency: no placement without a self-reading", async () => {
    const { host, hostIn, anchors, anchorPos, target } = await setup();
    send(host, { type: "delay.trim", nodeId: target.nodeId, delayTrimMs: 5 });
    send(host, { type: "calib.single", nodeId: target.nodeId });
    const sessionId = (await until(() => target.in.find((m) => m.type === "calib.prepare"))).sessionId as string;
    for (const p of [target, ...anchors]) send(p.ws, { type: "calib.ready", sessionId, mic: "ok" });
    await until(() => anchors[0]!.in.find((m) => m.type === "calib.start"));
    const meas = (tdoa: number) => [
      { emitterNodeId: target.nodeId, rep: 0, toaHostMs: 1, tdoaMs: tdoa, confidence: 0.9 },
      { emitterNodeId: target.nodeId, rep: 1, toaHostMs: 1, tdoaMs: tdoa, confidence: 0.9 },
    ];
    // Only the listeners report; the target never hears itself.
    anchors.forEach((a, i) =>
      send(a.ws, { type: "calib.report", sessionId, measurements: meas(40 + ms(dist(anchorPos[i]!, { x: 1.6, y: 1.1 }))) }),
    );
    await new Promise((r) => setTimeout(r, 500));
    const u = hostIn.filter((m) => m.type === "layout.update").pop();
    const me = (u?.nodes as Array<{ nodeId: string; calibrated: boolean }> | undefined)?.find(
      (n) => n.nodeId === target.nodeId,
    );
    expect(me?.calibrated ?? false).toBe(false);
  }, 10_000);

  test("a quick calibration is refused while a full one is running", async () => {
    const { host, hostIn, target } = await setup();
    send(host, { type: "calib.prepare", sessionId: "full-1" });
    await until(() => target.in.find((m) => m.type === "calib.prepare"));
    send(host, { type: "calib.single", nodeId: target.nodeId });
    const err = await until(() => hostIn.find((m) => m.type === "error"));
    expect(String(err.message)).toContain("full calibration");
    // and the full session's reports are still accepted afterwards
    send(host, { type: "calib.cancel", sessionId: "full-1" });
    // right after a cancel, chirps already queued on speakers may still sound: wait, then allow
    const before = hostIn.filter((m) => m.type === "error").length;
    send(host, { type: "calib.single", nodeId: target.nodeId });
    const err2 = await until(() => hostIn.filter((m) => m.type === "error")[before]);
    expect(String(err2.message)).toContain("settling");
    await new Promise((r) => setTimeout(r, 1600));
    send(host, { type: "calib.single", nodeId: target.nodeId });
    await until(() => target.in.filter((m) => m.type === "calib.prepare")[1]);
  }, 15_000);

  test("it says so when there is nothing to measure against yet", async () => {
    const { host, hostIn, target } = await setup(0);
    send(host, { type: "calib.single", nodeId: target.nodeId });
    const err = await until(() => hostIn.find((m) => m.type === "error"));
    expect(String(err.message)).toContain("Calibrate the room first");
  });

  test("an unknown speaker is refused", async () => {
    const { host, hostIn } = await setup();
    send(host, { type: "calib.single", nodeId: "nobody" });
    const err = await until(() => hostIn.find((m) => m.type === "error"));
    expect(err.code).toBe("BAD_MESSAGE");
  });
});
