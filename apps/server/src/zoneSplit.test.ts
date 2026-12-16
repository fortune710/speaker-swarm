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

describe("Smart Zone Split over the wire (DEF-229)", () => {
  let server: SwarmServer;
  let base: string;
  beforeAll(async () => {
    server = await startServer({ port: 0, resumeGraceMs: 500, idleTimeoutMs: 60_000 });
    base = `ws://127.0.0.1:${server.port}/ws`;
  });
  afterAll(() => server.stop());

  async function join(code: string, token: string, speakerType: string) {
    const ws = await open(base);
    const joined = next(ws, (m) => m.type === "room.joined");
    send(ws, { type: "room.join", code, joinToken: token, speakerType });
    return { ws, nodeId: (await joined).nodeId as string };
  }

  test("laptops carry the bass, phones do not, and the host can retype a device", async () => {
    const host = await open(base);
    send(host, { type: "room.create" });
    const created = await next(host, (m) => m.type === "room.created");
    const code = created.code as string;
    const token = created.joinToken as string;
    const laptop = await join(code, token, "laptop");
    const phone = await join(code, token, "phone");

    const state = next(host, (m) => m.type === "surround.state" && m.presetId === "zone_split");
    send(host, { type: "surround.set", enabled: true, presetId: "zone_split" });
    expect((await state).presetId).toBe("zone_split");

    const frameWith = (id: string, pred: (low: number) => boolean) =>
      next(host, (m) => {
        if (m.type !== "spatial.frame") return false;
        const mix = (m.mixes as Array<{ nodeId: string; lowGain?: number }>).find((x) => x.nodeId === id);
        return mix?.lowGain !== undefined && pred(mix.lowGain);
      });

    await frameWith(laptop.nodeId, (l) => l > 0);
    const phoneFrame = await frameWith(phone.nodeId, (l) => l === 0);
    expect(phoneFrame.type).toBe("spatial.frame");

    // Retype the phone as a laptop: it now carries bass too.
    const retyped = frameWith(phone.nodeId, (l) => l > 0);
    send(host, { type: "device.set", nodeId: phone.nodeId, speakerType: "laptop" });
    await retyped;
  });

  test("other presets send plain gains with no band split", async () => {
    const host = await open(base);
    send(host, { type: "room.create" });
    const created = await next(host, (m) => m.type === "room.created");
    await join(created.code as string, created.joinToken as string, "laptop");
    const frame = next(host, (m) => m.type === "spatial.frame");
    send(host, { type: "surround.set", enabled: true, presetId: "gentle_drift" });
    const mixes = (await frame).mixes as Array<{ lowGain?: number; highGain?: number }>;
    for (const m of mixes) {
      expect(m.lowGain).toBeUndefined();
      expect(m.highGain).toBeUndefined();
    }
  });
});
