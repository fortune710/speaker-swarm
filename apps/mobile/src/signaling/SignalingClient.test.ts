/// <reference types="bun" />
import { afterEach, beforeEach, describe, expect, test } from "bun:test";

import { SignalingClient } from "./SignalingClient";

class FakeSocket {
  static instances: FakeSocket[] = [];
  static readonly OPEN = 1;
  readyState = 0;
  sent: string[] = [];
  onopen: (() => void) | null = null;
  onclose: (() => void) | null = null;
  onerror: (() => void) | null = null;
  onmessage: ((ev: { data: unknown }) => void) | null = null;

  constructor(readonly url: string) {
    FakeSocket.instances.push(this);
  }
  send(data: string) {
    this.sent.push(data);
  }
  close() {
    this.readyState = 3;
    this.onclose?.();
  }
  // test helpers
  open() {
    this.readyState = FakeSocket.OPEN;
    this.onopen?.();
  }
  serverClose() {
    this.readyState = 3;
    this.onclose?.();
  }
  receive(data: unknown) {
    this.onmessage?.({ data: typeof data === "string" ? data : JSON.stringify(data) });
  }
}

const realWebSocket = globalThis.WebSocket;
const last = () => FakeSocket.instances[FakeSocket.instances.length - 1]!;
const tick = (ms = 0) => new Promise((r) => setTimeout(r, ms));

beforeEach(() => {
  FakeSocket.instances = [];
  (globalThis as unknown as { WebSocket: unknown }).WebSocket = FakeSocket;
});
afterEach(() => {
  (globalThis as unknown as { WebSocket: unknown }).WebSocket = realWebSocket;
});

describe("SignalingClient", () => {
  test("rejects connect() when no server is configured", async () => {
    await expect(new SignalingClient().connect()).rejects.toThrow("No signaling server configured");
  });

  test("connect() resolves once the socket opens", async () => {
    const client = new SignalingClient({ url: "ws://x/ws" });
    const p = client.connect();
    expect(last().url).toBe("ws://x/ws");
    last().open();
    await p;
    expect(client.connected).toBe(true);
  });

  test("send() stamps the protocol version and throws while disconnected", async () => {
    const client = new SignalingClient({ url: "ws://x/ws" });
    expect(() => client.send({ type: "room.leave" })).toThrow("WebSocket not connected");
    const p = client.connect();
    last().open();
    await p;
    client.send({ type: "room.leave" });
    expect(JSON.parse(last().sent[0]!)).toEqual({ v: 1, type: "room.leave" });
  });

  test("delivers valid server messages and drops malformed ones", async () => {
    const client = new SignalingClient({ url: "ws://x/ws" });
    const got: string[] = [];
    client.onMessage((m) => got.push(m.type));
    const p = client.connect();
    last().open();
    await p;

    last().receive({ v: 1, type: "clock.pong", t0: 1, t1: 2, t2: 3 });
    last().receive("not json");
    last().receive({ v: 1, type: "nonsense" });
    last().receive(new ArrayBuffer(4)); // binary frames are ignored for now
    expect(got).toEqual(["clock.pong"]);
  });

  test("notifies connection listeners and reconnects after an unexpected close", async () => {
    const client = new SignalingClient({ url: "ws://x/ws", maxBackoffMs: 5 });
    const states: boolean[] = [];
    client.onConnection((c) => states.push(c));
    const p = client.connect();
    last().open();
    await p;

    last().serverClose();
    expect(states).toEqual([true, false]);
    expect(client.connected).toBe(false);

    await tick(300);
    expect(FakeSocket.instances.length).toBe(2);
    last().open();
    expect(states).toEqual([true, false, true]);
  });

  test("connect() rejects after repeated failures to open", async () => {
    const client = new SignalingClient({
      url: "ws://x/ws",
      maxBackoffMs: 1,
      maxConnectAttempts: 2,
    });
    const p = client.connect();
    p.catch(() => {});
    for (let i = 0; i < 10 && FakeSocket.instances.length < 4; i++) {
      last().serverClose();
      await tick(20);
    }
    await expect(p).rejects.toThrow("unreachable");
  });

  test("the first socket counts toward maxConnectAttempts", async () => {
    const client = new SignalingClient({ url: "ws://x/ws", maxBackoffMs: 1, maxConnectAttempts: 1 });
    const p = client.connect();
    p.catch(() => {});
    last().serverClose();
    await expect(p).rejects.toThrow("unreachable");
    await tick(20);
    expect(FakeSocket.instances.length).toBe(1);
  });

  test("a manual connect() cancels the pending backoff retry", async () => {
    const client = new SignalingClient({ url: "ws://x/ws", maxBackoffMs: 30 });
    const first = client.connect();
    last().open();
    await first;
    last().serverClose(); // schedules a retry
    const before = FakeSocket.instances.length;
    const again = client.connect();
    expect(FakeSocket.instances.length).toBe(before + 1);
    await tick(100);
    expect(FakeSocket.instances.length).toBe(before + 1);
    last().open();
    await again;
    client.close();
  });

  test("an established session keeps retrying past maxConnectAttempts", async () => {
    const client = new SignalingClient({
      url: "ws://x/ws",
      maxBackoffMs: 1,
      maxConnectAttempts: 2,
    });
    const p = client.connect();
    last().open();
    await p;
    last().serverClose();
    for (let i = 0; i < 6; i++) {
      await tick(20);
      last().serverClose(); // every replacement socket fails
    }
    await tick(20);
    expect(FakeSocket.instances.length).toBeGreaterThan(4);
    last().open();
    expect(client.connected).toBe(true);
    client.close();
  });

  test("close() stops reconnecting", async () => {
    const client = new SignalingClient({ url: "ws://x/ws", maxBackoffMs: 1 });
    const p = client.connect();
    last().open();
    await p;
    client.close();
    await tick(50);
    expect(FakeSocket.instances.length).toBe(1);
    expect(client.connected).toBe(false);
  });

  test("setUrl() drops the old socket and the next connect uses the new URL", async () => {
    const client = new SignalingClient({ url: "ws://old/ws" });
    const p = client.connect();
    last().open();
    await p;

    client.setUrl("ws://new/ws");
    expect(client.connected).toBe(false);
    const p2 = client.connect();
    expect(last().url).toBe("ws://new/ws");
    last().open();
    await p2;
    expect(client.connected).toBe(true);
  });

  test("getUrl() reports the configured URL and follows setUrl()", () => {
    const client = new SignalingClient({ url: "ws://old/ws" });
    expect(client.getUrl()).toBe("ws://old/ws");
    client.setUrl("ws://new/ws");
    expect(client.getUrl()).toBe("ws://new/ws");
    expect(new SignalingClient({}).getUrl()).toBeUndefined();
  });

  test("forceReconnect() replaces a half-dead socket straight away and reports the blip", async () => {
    const client = new SignalingClient({ url: "ws://x/ws" });
    const states: boolean[] = [];
    client.onConnection((c) => states.push(c));
    const p = client.connect();
    last().open();
    await p;
    const first = last();

    client.forceReconnect();
    expect(FakeSocket.instances).toHaveLength(2);
    expect(last()).not.toBe(first);
    expect(client.connected).toBe(false);
    last().open();
    expect(client.connected).toBe(true);
    expect(states).toEqual([true, false, true]);

    first.serverClose(); // the old socket finally reports closed: must not disturb the new one
    expect(client.connected).toBe(true);
  });

  test("forceReconnect() does nothing after an intentional close or with no URL", () => {
    const client = new SignalingClient({ url: "ws://x/ws" });
    client.close();
    client.forceReconnect();
    expect(FakeSocket.instances).toHaveLength(0);
    new SignalingClient({}).forceReconnect();
    expect(FakeSocket.instances).toHaveLength(0);
  });

  test("setUrl() with the same URL keeps the connection", async () => {
    const client = new SignalingClient({ url: "ws://x/ws" });
    const p = client.connect();
    last().open();
    await p;
    client.setUrl("ws://x/ws");
    expect(client.connected).toBe(true);
    expect(FakeSocket.instances.length).toBe(1);
  });
});
