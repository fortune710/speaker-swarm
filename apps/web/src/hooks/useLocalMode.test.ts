import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test";

let statusDelayMs = 0;
const calls: string[] = [];
mock.module("../lib/tauriBridge", () => ({
  getLanRelayStatus: async () => {
    calls.push("status:start");
    await new Promise((r) => setTimeout(r, statusDelayMs));
    calls.push("status:done");
    return { origin: "https://192.168.1.20:8443", hostOrigin: "http://127.0.0.1:51234" };
  },
  startLanRelay: async () => ({ origin: "https://192.168.1.20:8443", hostOrigin: "http://127.0.0.1:51234" }),
  stopLanRelay: async () => undefined,
}));

import { getLocalModeState, resetLocalModeState } from "../lib/localModeStore";

const g = globalThis as Record<string, unknown>;

describe("localModeReady (reload restore)", () => {
  beforeEach(() => {
    calls.length = 0;
    g.__TAURI_INTERNALS__ = {};
    g.location = { protocol: "tauri:", host: "localhost" };
  });

  afterEach(() => {
    resetLocalModeState(); // the store is module-global: do not leak into other tests
    delete g.__TAURI_INTERNALS__;
  });

  test("points signaling at the running relay and only resolves once that is done", async () => {
    statusDelayMs = 40; // a slow status reply must not let a connect slip through first
    const { localModeReady } = await import("./useLocalMode");
    const { getSignalingClient } = await import("../signaling/SignalingClient");
    const client = getSignalingClient();
    const urls: string[] = [];
    const orig = client.setUrl.bind(client);
    client.setUrl = (u: string) => {
      urls.push(u);
      orig(u);
    };
    // The room was a Bluetooth room before the reload: the restore must keep that, or the
    // host page never starts the Bluetooth link again.
    const mem = new Map<string, string>([["swarm.localMode", "bluetooth"]]);
    g.sessionStorage = { getItem: (k: string) => mem.get(k) ?? null, setItem: () => undefined, removeItem: () => undefined };
    const p = localModeReady();
    expect(urls).toEqual([]); // not yet: still waiting for the status
    await p;
    expect(calls).toEqual(["status:start", "status:done"]);
    expect(urls).toEqual(["ws://127.0.0.1:51234/ws"]);
    expect(getLocalModeState().mode).toBe("bluetooth");
    delete g.sessionStorage;
    await localModeReady(); // memoised: no second lookup
    expect(calls.length).toBe(2);
  });
});
