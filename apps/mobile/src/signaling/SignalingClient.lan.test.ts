/// <reference types="bun" />
import { afterEach, beforeEach, describe, expect, test } from "bun:test";

import { NetworkGuard } from "../lan/networkGuard";
import { SignalingClient } from "./SignalingClient";

let opened: string[] = [];
const realWebSocket = globalThis.WebSocket;

class StubSocket {
  static readonly OPEN = 1;
  binaryType = "blob";
  readyState = 0;
  onopen: (() => void) | null = null;
  onclose: (() => void) | null = null;
  onerror: (() => void) | null = null;
  onmessage: ((e: { data: unknown }) => void) | null = null;
  constructor(url: string) {
    opened.push(url);
    queueMicrotask(() => {
      this.readyState = 1;
      this.onopen?.();
    });
  }
  send() {}
  close() {
    this.readyState = 3;
    this.onclose?.();
  }
}

beforeEach(() => {
  opened = [];
  (globalThis as { WebSocket: unknown }).WebSocket = StubSocket;
});
afterEach(() => {
  globalThis.WebSocket = realWebSocket;
});

describe("SignalingClient in local-only mode", () => {
  test("refuses a public server without opening a socket", async () => {
    const c = new SignalingClient({ url: "wss://swarm.example.com/ws", guard: NetworkGuard.localOnly() });
    await expect(c.connect()).rejects.toThrow(/local-only/);
    expect(opened).toEqual([]);
  });

  test("connects to a LAN relay", async () => {
    const c = new SignalingClient({ url: "ws://192.168.1.5:4443/ws", guard: NetworkGuard.localOnly() });
    await c.connect();
    expect(opened).toEqual(["ws://192.168.1.5:4443/ws"]);
    c.close();
  });

  test("setUrl to a public host is refused on the next connect", async () => {
    const c = new SignalingClient({ url: "ws://192.168.1.5:4443/ws", guard: NetworkGuard.localOnly() });
    c.setUrl("wss://swarm.example.com/ws");
    await expect(c.connect()).rejects.toThrow(/local-only/);
    expect(opened).toEqual([]);
  });
});

describe("SignalingClient prepare hook (certificate pinning)", () => {
  test("runs before the socket opens", async () => {
    const order: string[] = [];
    const c = new SignalingClient({
      url: "wss://192.168.1.5:4443/ws",
      prepare: async () => void order.push("prepare"),
    });
    const orig = (globalThis as { WebSocket: unknown }).WebSocket as typeof StubSocket;
    (globalThis as { WebSocket: unknown }).WebSocket = class extends orig {
      constructor(u: string) {
        order.push("socket");
        super(u);
      }
    };
    await c.connect();
    expect(order).toEqual(["prepare", "socket"]);
    c.close();
  });

  test("a failing prepare rejects connect and never opens a socket", async () => {
    const c = new SignalingClient({
      url: "wss://192.168.1.5:4443/ws",
      prepare: async () => {
        throw new Error("no pin");
      },
    });
    await expect(c.connect()).rejects.toThrow("no pin");
    expect(opened).toEqual([]);
  });
});
