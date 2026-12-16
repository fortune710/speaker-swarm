import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { PROTOCOL_VERSION, SPOTLIGHT_TIMING, type AnyMessage } from "@swarm/core";
import { startServer, type SwarmServer } from "./index";

type Msg = AnyMessage & Record<string, unknown>;
const open = (url: string) =>
  new Promise<WebSocket>((resolve) => {
    const ws = new WebSocket(url);
    ws.addEventListener("open", () => resolve(ws));
  });
function inbox(ws: WebSocket) {
  const all: Array<Msg & { at: number }> = [];
  ws.addEventListener("message", (ev) => all.push({ ...(JSON.parse(String(ev.data)) as Msg), at: performance.now() }));
  return all;
}
async function until<T>(fn: () => T | undefined, ms = 4000): Promise<T> {
  const t0 = Date.now();
  for (;;) {
    const v = fn();
    if (v !== undefined) return v;
    if (Date.now() - t0 > ms) throw new Error("timeout");
    await new Promise((r) => setTimeout(r, 5));
  }
}
const send = (ws: WebSocket, m: Record<string, unknown>) =>
  ws.send(JSON.stringify({ v: PROTOCOL_VERSION, ...m }));

type Mix = { nodeId: string; gain: number };
const gains = (m: Msg) => Object.fromEntries((m.mixes as Mix[]).map((x) => [x.nodeId, x.gain]));

describe("Throw-to-Hand-Off (DEF-232)", () => {
  let server: SwarmServer;
  let base: string;
  beforeAll(async () => {
    server = await startServer({ port: 0, resumeGraceMs: 500, idleTimeoutMs: 60_000 });
    base = `ws://127.0.0.1:${server.port}/ws`;
  });
  afterAll(() => server.stop());

  async function room(throwAllowed = true) {
    const host = await open(base);
    const hostIn = inbox(host);
    send(host, { type: "room.create" });
    const created = await until(() => hostIn.find((m) => m.type === "room.created"));
    const nodes: Array<{ ws: WebSocket; in: ReturnType<typeof inbox>; nodeId: string }> = [];
    const corners = [
      { x: 0, y: 0 },
      { x: 4, y: 0 },
      { x: 4, y: 3 },
      { x: 0, y: 3 },
    ];
    for (let i = 0; i < 4; i++) {
      const ws = await open(base);
      const msgs = inbox(ws);
      send(ws, { type: "room.join", code: created.code, joinToken: created.joinToken });
      const id = (await until(() => msgs.find((m) => m.type === "room.joined"))).nodeId as string;
      nodes.push({ ws, in: msgs, nodeId: id });
      send(host, { type: "layout.override", nodeId: id, position: corners[i] });
    }
    send(host, { type: "room.permissions", throwAllowed });
    await new Promise((r) => setTimeout(r, 100));
    return { host, hostIn, nodes };
  }

  test("a 'program' throw puts the spotlight on the speaker it points at, then eases back", async () => {
    const { host, hostIn, nodes } = await room();
    const target = nodes[2]!.nodeId;
    const t0 = performance.now();
    send(host, {
      type: "throw.intent",
      soundId: "program",
      origin: { x: 0, y: 0 },
      velocity: { x: 4, y: 3 },
      targetNodeId: target,
      hostTimeMs: Date.now(),
    });
    const state = await until(() => hostIn.find((m) => m.type === "spotlight.state" && m.active === true));
    expect(state.targetNodeIds).toEqual([target]);
    expect(state.rampMs).toBe(SPOTLIGHT_TIMING.rampMs);

    // Within 150 ms a spatial frame already favours the target.
    const shifted = await until(() => {
      const f = hostIn.find((m) => m.type === "spatial.frame" && m.at > t0 && gains(m)[target]! > gains(m)[nodes[0]!.nodeId]! * 1.05);
      return f;
    }, 1500);
    expect(shifted.at - t0).toBeLessThan(150);

    // The spotlight ends on its own and the sound is balanced again.
    const ended = await until(
      () => hostIn.find((m) => m.type === "spotlight.state" && m.active === false),
      SPOTLIGHT_TIMING.rampMs + SPOTLIGHT_TIMING.holdMs + SPOTLIGHT_TIMING.releaseMs + 2000,
    );
    expect(ended.type).toBe("spotlight.state");
    const last = [...hostIn].reverse().find((m) => m.type === "spatial.frame")!;
    const g = Object.values(gains(last));
    expect(Math.max(...g) - Math.min(...g)).toBeLessThan(0.02);
  }, 15_000);

  test("a second swipe during the hold hands over smoothly: no speaker jumps", async () => {
    const { host, hostIn, nodes } = await room();
    const [a, b] = [nodes[1]!.nodeId, nodes[2]!.nodeId];
    const swipe = (target: string) =>
      send(host, {
        type: "throw.intent",
        soundId: "program",
        origin: { x: 0, y: 0 },
        velocity: { x: 4, y: 3 },
        targetNodeId: target,
        hostTimeMs: Date.now(),
      });
    swipe(a);
    // The server's own start time and frame clock say when A's ramp has really finished.
    const st = await until(() => hostIn.find((m) => m.type === "spotlight.state" && m.active === true));
    const held = await until(
      () =>
        hostIn.find(
          (m) => m.type === "spatial.frame" && (m.hostTimeMs as number) >= (st.startedHostMs as number) + SPOTLIGHT_TIMING.rampMs,
        ),
      SPOTLIGHT_TIMING.rampMs + 2000,
    );
    expect(gains(held)[a]!).toBeGreaterThan(gains(held)[nodes[0]!.nodeId]!);
    const mark = Math.max(0, hostIn.length - 1); // include the frame just before the swipe
    swipe(b);
    await new Promise((r) => setTimeout(r, 150));
    swipe(nodes[3]!.nodeId); // and another hand-off while the first is still easing out
    await new Promise((r) => setTimeout(r, 400));
    const frames = hostIn.slice(mark).filter((m) => m.type === "spatial.frame");
    expect(frames.length).toBeGreaterThan(5);
    // Between consecutive frames (~33 ms) no speaker's gain jumps by more than 0.15.
    for (let i = 1; i < frames.length; i++) {
      for (const id of [a, b, nodes[3]!.nodeId]) {
        const d = Math.abs(gains(frames[i]!)[id]! - gains(frames[i - 1]!)[id]!);
        expect(d).toBeLessThan(0.15);
      }
    }
  }, 10_000);

  test("a swipe with no named speaker picks the one it points toward", async () => {
    const { host, hostIn, nodes } = await room();
    send(host, {
      type: "throw.intent",
      soundId: "program",
      origin: { x: 2, y: 1.5 },
      velocity: { x: 6, y: -1.5 },
      hostTimeMs: Date.now(),
    });
    const state = await until(() => hostIn.find((m) => m.type === "spotlight.state" && m.active === true));
    expect(state.targetNodeIds).toEqual([nodes[1]!.nodeId]);
  });

  test("it respects the host's switch: throwing disabled means no spotlight for guests", async () => {
    const { hostIn, nodes } = await room(false);
    const guest = nodes[0]!;
    send(guest.ws, {
      type: "throw.intent",
      soundId: "program",
      origin: { x: 0, y: 0 },
      velocity: { x: 4, y: 3 },
      hostTimeMs: Date.now(),
    });
    await until(() => guest.in.find((m) => m.type === "error"));
    await new Promise((r) => setTimeout(r, 200));
    expect(hostIn.some((m) => m.type === "spotlight.state")).toBe(false);
  });

  test("other sounds still throw as before and start no spotlight", async () => {
    const { host, hostIn } = await room();
    send(host, {
      type: "throw.intent",
      soundId: "click",
      origin: { x: 0, y: 0 },
      velocity: { x: 4, y: 3 },
      hostTimeMs: Date.now(),
    });
    await until(() => hostIn.find((m) => m.type === "throw.state"));
    expect(hostIn.some((m) => m.type === "spotlight.state")).toBe(false);
  });

  test("surround keeps working underneath and returns to its own motion afterwards", async () => {
    const { host, hostIn, nodes } = await room();
    send(host, { type: "surround.set", enabled: true, presetId: "gentle_drift", intensity: "dramatic" });
    await until(() => hostIn.find((m) => m.type === "spatial.frame" && m.soundId === "surround"));
    send(host, {
      type: "throw.intent",
      soundId: "program",
      origin: { x: 0, y: 0 },
      velocity: { x: 4, y: 3 },
      targetNodeId: nodes[2]!.nodeId,
      hostTimeMs: Date.now(),
    });
    await until(() => hostIn.find((m) => m.type === "spotlight.state" && m.active === false), 12_000);
    const t = performance.now();
    const after = await until(() => hostIn.find((m) => m.type === "spatial.frame" && m.at > t + 100), 2000);
    // Gentle Drift is still running: the frame is not the flat resting mix.
    const g = Object.values(gains(after));
    expect(Math.max(...g) - Math.min(...g)).toBeGreaterThan(0.001);
  }, 20_000);
});
