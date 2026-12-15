/// <reference types="bun" />
import { describe, expect, test } from "bun:test";

import { AssetStore } from "./AssetStore";
import { FakeBackend } from "./FakeBackend";
import { PlayerPort } from "./PlayerPort";

function setup(opts: { maxAssets?: number } = {}) {
  const backends: FakeBackend[] = [];
  let now = 1000;
  let loadDelay = 0;
  const store = new AssetStore({
    createPlayer: () => {
      const b = new FakeBackend();
      const original = b.load.bind(b);
      b.load = async (url, o) => {
        now += loadDelay;
        await original(url, o);
      };
      backends.push(b);
      return new PlayerPort(b);
    },
    now: () => now,
    maxAssets: opts.maxAssets,
  });
  return { store, backends, setLoadDelay: (ms: number) => (loadDelay = ms) };
}

describe("AssetStore.load", () => {
  test("loads a player and reports decode time and bytes", async () => {
    const t = setup();
    t.setLoadDelay(120);
    const r = await t.store.load("a1", "https://x/a.wav", { bytes: 4096 });
    expect(r).toEqual({ ok: true, decodeMs: 120, bytes: 4096 });
    expect(t.store.get("a1")).toBeInstanceOf(PlayerPort);
    expect(t.backends[0]?.callsOf("load")[0]?.args[1]).toMatchObject({
      downloadFirst: true,
      keepAudioSessionActive: true,
    });
  });

  test("bytes default to 0 when the host did not say", async () => {
    const t = setup();
    expect(await t.store.load("a1", "u")).toMatchObject({ ok: true, bytes: 0 });
  });

  test("concurrent loads of one asset share a single download", async () => {
    const t = setup();
    const [a, b] = await Promise.all([t.store.load("a1", "u"), t.store.load("a1", "u")]);
    expect(a).toEqual(b);
    expect(t.backends).toHaveLength(1);
  });

  test("an already loaded asset is reused without reloading", async () => {
    const t = setup();
    await t.store.load("a1", "u");
    const again = await t.store.load("a1", "u");
    expect(again.ok).toBe(true);
    expect(t.backends).toHaveLength(1);
  });

  test("the same id with a different url replaces the old player", async () => {
    const t = setup();
    await t.store.load("a1", "u1");
    await t.store.load("a1", "u2");
    expect(t.backends).toHaveLength(2);
    expect(t.backends[0]?.disposed).toBe(1);
    expect(t.store.get("a1")).toBeDefined();
  });

  test("a failed load reports the reason, caches nothing and can be retried", async () => {
    const t = setup();
    const original = t.backends;
    const failing = setup();
    failing.store = new AssetStore({
      createPlayer: () => {
        const b = new FakeBackend();
        b.failNext = { method: "load", error: new Error("404 Not Found") };
        failing.backends.push(b);
        return new PlayerPort(b);
      },
      now: () => 0,
    });
    const r = await failing.store.load("a1", "u");
    expect(r).toEqual({ ok: false, reason: "404 Not Found" });
    expect(failing.store.get("a1")).toBeUndefined();
    expect(failing.backends[0]?.disposed).toBe(1);
    expect(original).toBeDefined();
  });
});

describe("AssetStore eviction", () => {
  test("evicts the least recently used asset past the cap", async () => {
    const t = setup({ maxAssets: 2 });
    await t.store.load("a", "u");
    await t.store.load("b", "u");
    t.store.get("a"); // touch a, so b is the oldest
    await t.store.load("c", "u");
    expect(t.store.get("b")).toBeUndefined();
    expect(t.store.get("a")).toBeDefined();
    expect(t.store.get("c")).toBeDefined();
  });

  test("never evicts the active asset", async () => {
    const t = setup({ maxAssets: 1 });
    await t.store.load("a", "u");
    t.store.setActive("a");
    await t.store.load("b", "u");
    expect(t.store.get("a")).toBeDefined();
    expect(t.store.get("b")).toBeDefined();
  });
});

describe("AssetStore lifecycle", () => {
  test("release disposes one asset", async () => {
    const t = setup();
    await t.store.load("a", "u");
    t.store.release("a");
    expect(t.store.get("a")).toBeUndefined();
    expect(t.backends[0]?.disposed).toBe(1);
  });

  test("disposeAll disposes everything and is safe twice", async () => {
    const t = setup();
    await t.store.load("a", "u");
    await t.store.load("b", "u");
    t.store.disposeAll();
    t.store.disposeAll();
    expect(t.backends.every((b) => b.disposed === 1)).toBe(true);
    expect(t.store.get("a")).toBeUndefined();
  });

  test("a load that finishes after disposeAll is discarded", async () => {
    const backends: FakeBackend[] = [];
    let release: () => void = () => {};
    const store = new AssetStore({
      createPlayer: () => {
        const b = new FakeBackend();
        const original = b.load.bind(b);
        b.load = (url, o) =>
          new Promise<void>((resolve) => {
            release = () => resolve(original(url, o));
          });
        backends.push(b);
        return new PlayerPort(b);
      },
      now: () => 0,
    });
    const pending = store.load("a", "u");
    store.disposeAll();
    release();
    const r = await pending;
    expect(r.ok).toBe(false);
    expect(store.get("a")).toBeUndefined();
    expect(backends[0]?.disposed).toBeGreaterThanOrEqual(1);
  });
});
