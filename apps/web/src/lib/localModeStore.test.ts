import { afterEach, describe, expect, test } from "bun:test";
import { getLocalModeState, resetLocalModeState, setLocalModeState, subscribeLocalMode } from "./localModeStore";

afterEach(resetLocalModeState);

test("starts off with no relay", () => {
  expect(getLocalModeState()).toEqual({ enabled: false });
});

test("notifies subscribers and stops after unsubscribe", () => {
  let calls = 0;
  const off = subscribeLocalMode(() => calls++);
  setLocalModeState({ enabled: true, relayOrigin: "https://192.168.1.20:8443" });
  expect(calls).toBe(1);
  expect(getLocalModeState().relayOrigin).toBe("https://192.168.1.20:8443");
  off();
  resetLocalModeState();
  expect(calls).toBe(1);
});

describe("remembered offline mode (survives a webview reload, like the relay)", () => {
  const g = globalThis as Record<string, unknown>;
  const mem = new Map<string, string>();
  const fakeStorage = {
    getItem: (k: string) => mem.get(k) ?? null,
    setItem: (k: string, v: string) => void mem.set(k, v),
    removeItem: (k: string) => void mem.delete(k),
  };

  test("saves and loads the mode", async () => {
    const { saveLocalMode, loadLocalMode } = await import("./localModeStore");
    g.sessionStorage = fakeStorage;
    try {
      saveLocalMode("bluetooth");
      expect(loadLocalMode()).toBe("bluetooth");
      saveLocalMode(null);
      expect(loadLocalMode()).toBeUndefined();
    } finally {
      delete g.sessionStorage;
      mem.clear();
    }
  });

  test("ignores junk and works without storage", async () => {
    const { saveLocalMode, loadLocalMode } = await import("./localModeStore");
    g.sessionStorage = fakeStorage;
    mem.set("swarm.localMode", "satellite");
    expect(loadLocalMode()).toBeUndefined();
    delete g.sessionStorage;
    mem.clear();
    expect(() => saveLocalMode("lan")).not.toThrow();
    expect(loadLocalMode()).toBeUndefined();
  });
});
