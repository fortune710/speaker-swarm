import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import {
  PROTOCOL_VERSION,
  decodeFramePacket,
  encodeFramePacket,
  type AnyMessage,
} from "@swarm/core";
import { startServer, type SwarmServer } from "./index";
import { Room, type ServerWebSocketLike } from "./Room";

let server: SwarmServer;
let base: string;

beforeAll(async () => {
  server = await startServer({ port: 0, resumeGraceMs: 500, idleTimeoutMs: 60_000 });
  base = `ws://127.0.0.1:${server.port}/ws`;
});
afterAll(() => server.stop());

interface Peer {
  ws: WebSocket;
  nodeId: string;
  msgs: AnyMessage[];
  bins: Uint8Array[];
}

async function open(): Promise<Peer> {
  const ws = new WebSocket(base);
  ws.binaryType = "arraybuffer";
  const peer: Peer = { ws, nodeId: "", msgs: [], bins: [] };
  ws.addEventListener("message", (ev) => {
    if (typeof ev.data === "string") peer.msgs.push(JSON.parse(ev.data) as AnyMessage);
    else peer.bins.push(new Uint8Array(ev.data as ArrayBuffer));
  });
  await new Promise<void>((r) => ws.addEventListener("open", () => r()));
  return peer;
}

async function until(pred: () => boolean, ms = 1500): Promise<void> {
  const end = Date.now() + ms;
  while (!pred()) {
    if (Date.now() > end) throw new Error("timeout");
    await new Promise((r) => setTimeout(r, 5));
  }
}

const send = (p: Peer, m: Record<string, unknown>) =>
  p.ws.send(JSON.stringify({ v: PROTOCOL_VERSION, ...m }));

async function room(nodes = 2): Promise<{ host: Peer; nodes: Peer[]; code: string; token: string }> {
  const host = await open();
  send(host, { type: "room.create" });
  await until(() => host.msgs.some((m) => m.type === "room.created"));
  const created = host.msgs.find((m) => m.type === "room.created") as {
    code: string;
    joinToken: string;
    nodeId: string;
  };
  host.nodeId = created.nodeId;
  const out: Peer[] = [];
  for (let i = 0; i < nodes; i++) out.push(await join(created.code, created.joinToken));
  return { host, nodes: out, code: created.code, token: created.joinToken };
}

async function join(code: string, joinToken: string): Promise<Peer> {
  const n = await open();
  send(n, { type: "room.join", code, joinToken });
  await until(() => n.msgs.some((m) => m.type === "room.joined"));
  n.nodeId = (n.msgs.find((m) => m.type === "room.joined") as { nodeId: string }).nodeId;
  return n;
}

const START = {
  type: "stream.start",
  streamId: "s1",
  sourceKind: "system-audio",
  codec: "pcm",
  frameMs: 20,
  sampleRate: 48000,
  channels: 2,
  playoutDelayMs: 250,
};

const frame = (seq: number) =>
  encodeFramePacket({ seq, captureHostMs: 1000 + seq * 20, sampleIndex: seq * 960, silence: false, payload: new Uint8Array([seq & 255, 1, 2, 3]) });

describe("stream.* control relay (DEF-221/222)", () => {
  test("host stream.start reaches every node; nodes cannot start streams", async () => {
    const { host, nodes } = await room(2);
    send(host, START);
    await until(() => nodes.every((n) => n.msgs.some((m) => m.type === "stream.start")));
    const got = nodes[0]!.msgs.find((m) => m.type === "stream.start") as { playoutDelayMs: number; sourceKind: string };
    expect(got.playoutDelayMs).toBe(250);
    expect(got.sourceKind).toBe("system-audio");

    send(nodes[0]!, { ...START, streamId: "evil" });
    await until(() => nodes[0]!.msgs.some((m) => m.type === "error"));
    expect((nodes[0]!.msgs.find((m) => m.type === "error") as { code: string }).code).toBe("FORBIDDEN");
    expect(nodes[1]!.msgs.filter((m) => m.type === "stream.start").length).toBe(1);
  });

  test("playout delay outside 150–500 ms is rejected", async () => {
    const { host } = await room(1);
    send(host, { ...START, playoutDelayMs: 900 });
    await until(() => host.msgs.some((m) => m.type === "error"));
    expect((host.msgs.find((m) => m.type === "error") as { code: string }).code).toBe("BAD_MESSAGE");
  });

  test("late joiner receives the stream snapshot with the latest delay", async () => {
    const { host, code, token } = await room(1);
    send(host, START);
    send(host, { type: "stream.config", streamId: "s1", playoutDelayMs: 400 });
    await new Promise((r) => setTimeout(r, 50));
    const late = await join(code, token);
    await until(() => late.msgs.some((m) => m.type === "stream.start"));
    const snap = late.msgs.find((m) => m.type === "stream.start") as { playoutDelayMs: number; streamId: string };
    expect(snap.streamId).toBe("s1");
    expect(snap.playoutDelayMs).toBe(400);
  });

  test("stream.stop notifies nodes and clears the snapshot for later joiners", async () => {
    const { host, nodes, code, token } = await room(1);
    send(host, START);
    await until(() => nodes[0]!.msgs.some((m) => m.type === "stream.start"));
    send(host, { type: "stream.stop", streamId: "s1", reason: "source-ended" });
    await until(() => nodes[0]!.msgs.some((m) => m.type === "stream.stop"));
    expect((nodes[0]!.msgs.find((m) => m.type === "stream.stop") as { reason: string }).reason).toBe("source-ended");
    const late = await join(code, token);
    await new Promise((r) => setTimeout(r, 80));
    expect(late.msgs.some((m) => m.type === "stream.start")).toBe(false);
  });

  test("stream.stats goes to the host only", async () => {
    const { host, nodes } = await room(2);
    send(host, START);
    await until(() => nodes[0]!.msgs.some((m) => m.type === "stream.start"));
    send(nodes[0]!, { type: "stream.stats", streamId: "s1", recommendedDelayMs: 310, jitterMs: 12, concealed: 3, rebuffers: 0, queueFrames: 9 });
    await until(() => host.msgs.some((m) => m.type === "stream.stats"));
    expect((host.msgs.find((m) => m.type === "stream.stats") as { recommendedDelayMs: number }).recommendedDelayMs).toBe(310);
    await new Promise((r) => setTimeout(r, 60));
    expect(nodes[1]!.msgs.some((m) => m.type === "stream.stats")).toBe(false);
  });
});

describe("binary audio frame relay", () => {
  test("host frames reach nodes bit-exact, in order, and are not echoed to the host", async () => {
    const { host, nodes } = await room(3);
    send(host, START);
    await until(() => nodes.every((n) => n.msgs.some((m) => m.type === "stream.start")));
    for (let i = 0; i < 25; i++) host.ws.send(frame(i));
    await until(() => nodes.every((n) => n.bins.length === 25));
    for (const n of nodes) {
      expect(n.bins.map((b) => decodeFramePacket(b).seq)).toEqual(Array.from({ length: 25 }, (_, i) => i));
      expect(Array.from(n.bins[3]!)).toEqual(Array.from(frame(3)));
    }
    expect(host.bins.length).toBe(0);
  });

  test("frames from non-hosts, before stream.start, or malformed are dropped", async () => {
    const { host, nodes } = await room(2);
    host.ws.send(frame(1)); // no stream active yet
    send(host, START);
    await until(() => nodes[0]!.msgs.some((m) => m.type === "stream.start"));
    nodes[0]!.ws.send(frame(2)); // node trying to inject audio
    host.ws.send(new Uint8Array([0x53, 0x57, 1, 0, 9, 9])); // truncated frame
    host.ws.send(new Uint8Array([1, 2, 3, 4])); // not a frame at all
    host.ws.send(frame(3)); // the one valid frame
    await until(() => nodes[1]!.bins.length >= 1);
    await new Promise((r) => setTimeout(r, 80));
    expect(nodes[1]!.bins.map((b) => decodeFramePacket(b).seq)).toEqual([3]);
    expect(nodes[0]!.bins.map((b) => decodeFramePacket(b).seq)).toEqual([3]);
  });

  test("a slow consumer is dropped (not queued) so it cannot stall the others", () => {
    const sent: string[] = [];
    const mk = (name: string, buffered: number): ServerWebSocketLike & { getBufferedAmount(): number } => ({
      send: () => void sent.push(name),
      close: () => {},
      data: {},
      getBufferedAmount: () => buffered,
    });
    const r = new Room({ code: "ABCD", joinToken: "t", maxNodes: 5, resumeGraceMs: 1, idleTimeoutMs: 1000 });
    const clients = new Map([
      ["h", { nodeId: "h", role: "host" as const, resumeToken: "", ws: mk("h", 0), lastSeenMs: 0, rateWindowStart: 0, rateCount: 0 }],
      ["fast", { nodeId: "fast", role: "node" as const, resumeToken: "", ws: mk("fast", 0), lastSeenMs: 0, rateWindowStart: 0, rateCount: 0 }],
      ["slow", { nodeId: "slow", role: "node" as const, resumeToken: "", ws: mk("slow", 10_000_000), lastSeenMs: 0, rateWindowStart: 0, rateCount: 0 }],
    ]);
    (r as unknown as { clients: typeof clients }).clients = clients;
    const res = r.relayBinary(new Uint8Array([1]), "h", 256 * 1024);
    expect(res).toEqual({ sent: 1, dropped: 1 });
    expect(sent).toEqual(["fast"]);
  });
});
