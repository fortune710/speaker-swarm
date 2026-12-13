/// <reference types="bun" />
// Mobile playback against the real signaling server: a host uploads an asset and
// sends transport.play; the mobile node must load it, report ready and start on time.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { ClockService } from "@swarm/core/clock";
import { PROTOCOL_VERSION, type AnyMessage, type ServerMessage } from "@swarm/core/protocol";

import { startServer, type SwarmServer } from "../../../server/src/index";
import { FakeBackend } from "../playback/FakeBackend";
import { PlayerPort } from "../playback/PlayerPort";
import { SignalingClient } from "../signaling/SignalingClient";
import { nowMs } from "./clock";
import { createRoomPlayback } from "./roomPlayback";
import type { PlaybackState } from "../playback/PlaybackSession";

let server: SwarmServer;
const sockets: WebSocket[] = [];
const clients: SignalingClient[] = [];
const timersToClear: ReturnType<typeof setInterval>[] = [];
const clocks: ClockService[] = [];

beforeAll(async () => {
  server = await startServer({ port: 0, resumeGraceMs: 500, idleTimeoutMs: 60_000 });
});

afterAll(() => {
  for (const t of timersToClear) clearInterval(t);
  for (const c of clocks) c.stop();
  for (const c of clients) c.close();
  for (const s of sockets) s.close();
  server.stop();
});

const until = async (cond: () => boolean, ms = 4000) => {
  const start = Date.now();
  while (!cond()) {
    if (Date.now() - start > ms) throw new Error("condition not met in time");
    await new Promise((r) => setTimeout(r, 10));
  }
};

/** A tiny valid WAV (100 ms of silence at 8 kHz, 8-bit). */
function tinyWav(): Uint8Array {
  const data = new Uint8Array(800).fill(128);
  const buf = new ArrayBuffer(44 + data.length);
  const v = new DataView(buf);
  const w = (o: number, s: string) => [...s].forEach((c, i) => v.setUint8(o + i, c.charCodeAt(0)));
  w(0, "RIFF");
  v.setUint32(4, 36 + data.length, true);
  w(8, "WAVEfmt ");
  v.setUint32(16, 16, true);
  v.setUint16(20, 1, true);
  v.setUint16(22, 1, true);
  v.setUint32(24, 8000, true);
  v.setUint32(28, 8000, true);
  v.setUint16(32, 1, true);
  v.setUint16(34, 8, true);
  w(36, "data");
  v.setUint32(40, data.length, true);
  new Uint8Array(buf).set(data, 44);
  return new Uint8Array(buf);
}

async function createHost() {
  const ws = new WebSocket(`ws://127.0.0.1:${server.port}/ws`);
  sockets.push(ws);
  const messages: AnyMessage[] = [];
  ws.addEventListener("message", (ev) => messages.push(JSON.parse(String(ev.data)) as AnyMessage));
  await new Promise<void>((r) => ws.addEventListener("open", () => r()));
  ws.send(JSON.stringify({ v: PROTOCOL_VERSION, type: "room.create", displayName: "Host" }));
  await until(() => messages.some((m) => m.type === "room.created"));
  const created = messages.find((m) => m.type === "room.created") as Extract<
    AnyMessage,
    { type: "room.created" }
  >;
  return {
    ws,
    created,
    messages,
    send: (msg: Record<string, unknown>) => ws.send(JSON.stringify({ v: PROTOCOL_VERSION, ...msg })),
    upload: () =>
      fetch(`http://127.0.0.1:${server.port}/rooms/${created.code}/assets`, {
        method: "POST",
        headers: {
          "content-type": "audio/wav",
          "x-swarm-node-id": created.nodeId,
          "x-swarm-resume-token": created.resumeToken,
        },
        body: tinyWav(),
      }).then((r) => r.json() as Promise<{ assetId: string }>),
  };
}

async function joinMobile(code: string, joinToken: string) {
  const client = new SignalingClient({ url: `ws://127.0.0.1:${server.port}/ws` });
  clients.push(client);
  await client.connect();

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

  clocks.push(clock);
  const lockEvents: string[] = [];
  const backends: FakeBackend[] = [];
  const states: PlaybackState[] = [];
  const playback = createRoomPlayback({
    clock,
    origin: () => `http://127.0.0.1:${server.port}`,
    roomCode: code,
    locks: {
      update: (status) => lockEvents.push(status),
      dispose: () => lockEvents.push("disposed"),
    },
    send: (m) => client.send(m),
    onChange: (s) => states.push(s),
    createPlayer: () => {
      const b = new FakeBackend();
      backends.push(b);
      return new PlayerPort(b);
    },
  });
  client.onMessage((m) => playback.handleMessage(m as ServerMessage));
  const clockWatch = setInterval(() => playback.notifyClock(), 10);
  timersToClear.push(clockWatch);

  client.send({ type: "room.join", code, joinToken });
  clock.start();
  clock.burst();
  await until(() => clock.quality().samples >= 3);
  return { client, clock, playback, backends, states, lockEvents };
}

describe("mobile playback against the real server", () => {
  test("loads an uploaded asset from a relative URL and tells the host it is ready", async () => {
    const host = await createHost();
    const mobile = await joinMobile(host.created.code, host.created.joinToken);

    const { assetId } = await host.upload();
    await until(() => mobile.backends.length === 1);
    await until(() => mobile.states.at(-1)?.status === "ready");

    const loadedUrl = mobile.backends[0]!.callsOf("load")[0]?.args[0] as string;
    expect(loadedUrl).toBe(`http://127.0.0.1:${server.port}/rooms/${host.created.code}/assets/${assetId}`);

    await until(() =>
      host.messages.some(
        (m) =>
          m.type === "asset.readiness" &&
          m.assetId === assetId &&
          m.ready.length >= 1,
      ),
    );
    mobile.playback.dispose();
  });

  test("starts playing at the scheduled host time at the commanded position", async () => {
    const host = await createHost();
    const mobile = await joinMobile(host.created.code, host.created.joinToken);
    const { assetId } = await host.upload();
    await until(() => mobile.states.at(-1)?.status === "ready");

    const b = mobile.backends[0]!;
    const startHost = mobile.clock.hostTimeNow() + 400;
    host.send({ type: "transport.play", assetId, hostTimeMs: startHost, positionMs: 0 });

    await until(() => b.callsOf("seekToMs").length > 0);
    expect(b.callsOf("play")).toHaveLength(0); // not before its time
    await until(() => b.callsOf("play").length === 1, 2000);
    const actualHost = mobile.clock.hostTimeNow();
    expect(actualHost - startHost).toBeGreaterThanOrEqual(-30);
    expect(actualHost - startHost).toBeLessThan(150);
    expect(mobile.states.at(-1)?.status).toBe("playing");
    mobile.playback.dispose();
  });

  test("a node joining mid-playback gets the asset and starts at the live position", async () => {
    const host = await createHost();
    const early = await joinMobile(host.created.code, host.created.joinToken);
    const { assetId } = await host.upload();
    await until(() => early.states.at(-1)?.status === "ready");
    host.send({
      type: "transport.play",
      assetId,
      hostTimeMs: early.clock.hostTimeNow() - 2000,
      positionMs: 1000,
    });

    const late = await joinMobile(host.created.code, host.created.joinToken);
    await until(() => late.backends.length === 1 && late.backends[0]!.callsOf("play").length === 1);
    const seek = late.backends[0]!.callsOf("seekToMs").at(-1)?.args[0] as number;
    expect(seek).toBeGreaterThan(2900); // 1000 + ~2000 elapsed
    expect(seek).toBeLessThan(4500);
    early.playback.dispose();
    late.playback.dispose();
  });

  test("the sync locks follow playback and are released on dispose", async () => {
    const host = await createHost();
    const mobile = await joinMobile(host.created.code, host.created.joinToken);
    const { assetId } = await host.upload();
    await until(() => mobile.states.at(-1)?.status === "ready");
    host.send({
      type: "transport.play",
      assetId,
      hostTimeMs: mobile.clock.hostTimeNow() + 100,
      positionMs: 0,
    });
    await until(() => mobile.states.at(-1)?.status === "playing");
    expect(mobile.lockEvents).toContain("playing");
    mobile.playback.dispose();
    expect(mobile.lockEvents.at(-1)).toBe("disposed");
  });

  test("dispose stops everything", async () => {
    const host = await createHost();
    const mobile = await joinMobile(host.created.code, host.created.joinToken);
    const { assetId } = await host.upload();
    await until(() => mobile.states.at(-1)?.status === "ready");
    host.send({
      type: "transport.play",
      assetId,
      hostTimeMs: mobile.clock.hostTimeNow() + 500,
      positionMs: 0,
    });
    await until(() => mobile.backends[0]!.callsOf("seekToMs").length > 0);
    mobile.playback.dispose();
    await new Promise((r) => setTimeout(r, 700));
    expect(mobile.backends[0]!.callsOf("play")).toHaveLength(0);
    expect(mobile.backends[0]!.disposed).toBeGreaterThanOrEqual(1);
  });
});
