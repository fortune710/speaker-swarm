import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { PROTOCOL_VERSION, type AnyMessage } from "@swarm/core";
import { startServer, type SwarmServer } from "./index";

type Msg = AnyMessage & Record<string, unknown>;
const open = (url: string) =>
  new Promise<WebSocket>((resolve) => {
    const ws = new WebSocket(url);
    ws.addEventListener("open", () => resolve(ws));
  });
function next(ws: WebSocket, pred: (m: Msg) => boolean, ms = 3000): Promise<Msg> {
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

describe("Energy-Reactive Surround over the wire (DEF-228)", () => {
  let server: SwarmServer;
  let base: string;
  beforeAll(async () => {
    server = await startServer({ port: 0, resumeGraceMs: 500, idleTimeoutMs: 60_000 });
    base = `ws://127.0.0.1:${server.port}/ws`;
  });
  afterAll(() => server.stop());

  /** Host plus three speakers placed at the corners of a 4 x 3 m room. */
  async function room() {
    const host = await open(base);
    send(host, { type: "room.create" });
    const created = await next(host, (m) => m.type === "room.created");
    const guests: WebSocket[] = [];
    const ids: string[] = [];
    const corners = [
      { x: 0, y: 0 },
      { x: 4, y: 0 },
      { x: 4, y: 3 },
      { x: 0, y: 3 },
    ];
    for (let i = 0; i < 4; i++) {
      const ws = await open(base);
      const joined = next(ws, (m) => m.type === "room.joined");
      send(ws, { type: "room.join", code: created.code, joinToken: created.joinToken });
      const id = (await joined).nodeId as string;
      ids.push(id);
      guests.push(ws);
      send(host, { type: "layout.override", nodeId: id, position: corners[i] });
    }
    send(host, { type: "surround.set", enabled: true, presetId: "energy_reactive", intensity: "dramatic" });
    return { host, guests, ids };
  }

  const pos = (m: Msg) => m.position as { x: number; y: number };
  const dist = (p: { x: number; y: number }, q: { x: number; y: number }) => Math.hypot(p.x - q.x, p.y - q.y);
  const centre = { x: 2, y: 1.5 };
  const surroundFrame = (m: Msg) => m.type === "spatial.frame" && m.soundId === "surround";

  test("the host's energy moves the emphasis and each beat hops to the next speaker", async () => {
    const { host } = await room();
    send(host, { type: "audio.energy", level: 1, beatCount: 1, beat: true });
    const a = await next(host, (m) => surroundFrame(m) && dist(pos(m), centre) > 1);
    send(host, { type: "audio.energy", level: 1, beatCount: 2, beat: true });
    const b = await next(host, (m) => surroundFrame(m) && dist(pos(m), pos(a)) > 1.5);
    expect(dist(pos(b), centre)).toBeGreaterThan(1);
  });

  test("a guest cannot send energy", async () => {
    const { guests } = await room();
    const err = next(guests[0]!, (m) => m.type === "error");
    send(guests[0]!, { type: "audio.energy", level: 1, beatCount: 1 });
    expect((await err).code).toBeDefined();
  });

  test("energy that stops arriving fades back to the middle of the room", async () => {
    const { host } = await room();
    send(host, { type: "audio.energy", level: 1, beatCount: 3, beat: false });
    await next(host, (m) => surroundFrame(m) && dist(pos(m), centre) > 1);
    // No more energy: after the stale limit the emphasis settles at the centre.
    const calm = await next(host, (m) => surroundFrame(m) && dist(pos(m), centre) < 0.05, 9000);
    expect(calm.type).toBe("spatial.frame");
  }, 12_000);
});
