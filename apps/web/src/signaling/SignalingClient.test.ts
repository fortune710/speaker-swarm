import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { SignalingClient } from "./SignalingClient";

type Listener = (e?: unknown) => void;
class FakeWebSocket {
  static instances: FakeWebSocket[] = [];
  static OPEN = 1;
  static CONNECTING = 0;
  readyState = 0;
  binaryType = "";
  private listeners = new Map<string, Listener[]>();
  constructor(public url: string) {
    FakeWebSocket.instances.push(this);
  }
  addEventListener(type: string, fn: Listener) {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), fn]);
  }
  close() {
    this.readyState = 3;
  }
  sent: string[] = [];
  send(d: string) {
    this.sent.push(d);
  }
  receive(obj: unknown) {
    for (const fn of this.listeners.get("message") ?? []) (fn as (e: unknown) => void)({ data: JSON.stringify(obj) });
  }
  fire(type: string) {
    if (type === "open") this.readyState = 1;
    for (const fn of this.listeners.get(type) ?? []) fn();
  }
}

const g = globalThis as unknown as Record<string, unknown>;
let saved: unknown;
beforeEach(() => {
  saved = g.WebSocket;
  g.WebSocket = FakeWebSocket;
  g.location = { protocol: "http:", host: "localhost:5173" };
  FakeWebSocket.instances = [];
});
afterEach(() => {
  g.WebSocket = saved;
});

describe("SignalingClient socket replacement", () => {
  test("a late close from the retired socket does not disturb the new one", async () => {
    const c = new SignalingClient({ url: "ws://old/ws" });
    void c.connect().catch(() => undefined);
    const old = FakeWebSocket.instances[0]!;
    c.setUrl("ws://relay/ws");
    const p = c.connect();
    const fresh = FakeWebSocket.instances[1]!;
    fresh.fire("open");
    await p;
    expect(c.connected).toBe(true);
    old.fire("close"); // arrives after the switch
    expect(c.connected).toBe(true);
    expect(FakeWebSocket.instances.length).toBe(2); // no stray reconnect socket
    c.close();
  });

  test("switching servers clears the pending reconnect so retries still work", async () => {
    const c = new SignalingClient({ url: "ws://old/ws", maxBackoffMs: 10 });
    void c.connect().catch(() => undefined);
    FakeWebSocket.instances[0]!.fire("close"); // offline: schedules a retry
    c.setUrl("ws://relay/ws");
    const p = c.connect();
    const fresh = FakeWebSocket.instances.at(-1)!;
    fresh.fire("open");
    await p;
    const before = FakeWebSocket.instances.length;
    fresh.fire("close"); // the relay drops: must schedule a retry
    await new Promise((r) => setTimeout(r, 400));
    expect(FakeWebSocket.instances.length).toBeGreaterThan(before);
    c.close();
  });

  test("a resume join is sent once even if two callers ask after a retry", async () => {
    const c = new SignalingClient({ url: "ws://relay/ws", maxBackoffMs: 10 });
    void c.connect().catch(() => undefined);
    FakeWebSocket.instances[0]!.fire("close"); // first attempt fails before opening
    await new Promise((r) => setTimeout(r, 400)); // retry socket appears
    const ws = FakeWebSocket.instances.at(-1)!;
    ws.fire("open");
    const join = { type: "room.join", code: "ABCD", resumeToken: "r" } as const;
    // useRoom's reconnect handler and HostLobby both want to resume.
    expect(c.sendResume(join)).toBe(true);
    expect(c.sendResume(join)).toBe(false);
    expect(ws.sent.filter((m) => m.includes("room.join")).length).toBe(1);
    // Once the relay answers, a later resume (after another drop) may go out.
    ws.receive({ v: 1, type: "room.joined", code: "ABCD", nodeId: "n", resumeToken: "r2", role: "host", nodes: [], serverTimeMs: 0 });
    expect(c.sendResume(join)).toBe(true);
    c.close();
  });

  test("switching servers forgets an unanswered resume so the next one is sent", async () => {
    const c = new SignalingClient({ url: "ws://old/ws" });
    const first = c.connect();
    FakeWebSocket.instances[0]!.fire("open");
    await first;
    const join = { type: "room.join", code: "ABCD", resumeToken: "r" } as const;
    expect(c.sendResume(join)).toBe(true);
    c.setUrl("ws://relay/ws"); // closes the socket before any reply
    const second = c.connect();
    FakeWebSocket.instances.at(-1)!.fire("open");
    await second;
    expect(c.sendResume(join)).toBe(true);
    c.close();
  });
});
