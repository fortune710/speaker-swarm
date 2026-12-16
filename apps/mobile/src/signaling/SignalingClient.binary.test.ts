/// <reference types="bun" />
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { decodeFramePacket, encodeFramePacket } from "@swarm/core/stream";

import { SignalingClient } from "./SignalingClient";

class FakeSocket {
  static instances: FakeSocket[] = [];
  static readonly OPEN = 1;
  readyState = 0;
  binaryType = "blob";
  sent: Array<string | Uint8Array> = [];
  onopen: (() => void) | null = null;
  onclose: (() => void) | null = null;
  onerror: (() => void) | null = null;
  onmessage: ((ev: { data: unknown }) => void) | null = null;

  constructor(readonly url: string) {
    FakeSocket.instances.push(this);
  }
  send(data: string | Uint8Array) {
    this.sent.push(data);
  }
  close() {
    this.readyState = 3;
    this.onclose?.();
  }
  open() {
    this.readyState = FakeSocket.OPEN;
    this.onopen?.();
  }
  receive(data: unknown) {
    this.onmessage?.({ data });
  }
}

const realWebSocket = globalThis.WebSocket;
const last = () => FakeSocket.instances[FakeSocket.instances.length - 1]!;

async function connected() {
  const client = new SignalingClient({ url: "ws://x/ws" });
  const p = client.connect();
  last().open();
  await p;
  return client;
}

const frame = (seq: number) =>
  encodeFramePacket({
    seq,
    captureHostMs: 1_000 + seq * 20,
    sampleIndex: seq * 960,
    silence: false,
    payload: new Uint8Array([1, 2, 3, 4]),
  });

beforeEach(() => {
  FakeSocket.instances = [];
  (globalThis as unknown as { WebSocket: unknown }).WebSocket = FakeSocket;
});
afterEach(() => {
  (globalThis as unknown as { WebSocket: unknown }).WebSocket = realWebSocket;
});

describe("SignalingClient binary frames (live stream)", () => {
  test("asks the socket for ArrayBuffers so frames arrive as bytes, not Blobs", async () => {
    await connected();
    expect(last().binaryType).toBe("arraybuffer");
  });

  test("sendBinary writes the bytes to the open socket and reports success", async () => {
    const client = await connected();
    const bytes = frame(7);
    expect(client.sendBinary(bytes)).toBe(true);
    expect(last().sent).toEqual([bytes]);
  });

  test("sendBinary is dropped, not queued or thrown, while the socket is not open", () => {
    const client = new SignalingClient({ url: "ws://x/ws" });
    expect(client.sendBinary(frame(1))).toBe(false);

    void client.connect().catch(() => undefined);
    // Socket exists but has not opened yet.
    expect(client.sendBinary(frame(2))).toBe(false);
    expect(last().sent).toEqual([]);
  });

  test("a frame sent by the host decodes back to the same packet on a node", async () => {
    const host = await connected();
    host.sendBinary(frame(42));
    const wire = last().sent[0] as Uint8Array;

    FakeSocket.instances = [];
    const node = await connected();
    const got: ArrayBuffer[] = [];
    node.onBinary((b) => got.push(b));
    last().receive(wire.buffer.slice(wire.byteOffset, wire.byteOffset + wire.byteLength));

    expect(got).toHaveLength(1);
    const packet = decodeFramePacket(new Uint8Array(got[0]!));
    expect(packet.seq).toBe(42);
    expect(packet.captureHostMs).toBe(1_000 + 42 * 20);
    expect(Array.from(packet.payload)).toEqual([1, 2, 3, 4]);
  });

  test("text messages still go to onMessage and never to onBinary", async () => {
    const client = await connected();
    const binary: unknown[] = [];
    const json: unknown[] = [];
    client.onBinary((b) => binary.push(b));
    client.onMessage((m) => json.push(m));

    last().receive(JSON.stringify({ v: 1, type: "pong", serverTimeMs: 5 }));
    expect(binary).toHaveLength(0); // text never reaches the binary handlers
    const jsonAfterText = json.length;

    last().receive(new ArrayBuffer(30));
    expect(binary).toHaveLength(1);
    expect(json.length).toBe(jsonAfterText); // binary never reaches the JSON handlers
  });

  test("onBinary returns an unsubscribe, and one throwing handler does not starve the rest", async () => {
    const client = await connected();
    const seen: number[] = [];
    client.onBinary(() => {
      throw new Error("handler bug");
    });
    const off = client.onBinary((b) => seen.push(b.byteLength));

    last().receive(new ArrayBuffer(10));
    off();
    last().receive(new ArrayBuffer(20));

    expect(seen).toEqual([10]);
  });
});
