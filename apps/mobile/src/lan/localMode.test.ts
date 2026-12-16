/// <reference types="bun" />
import { describe, expect, test } from "bun:test";

import { createLocalMode } from "./localMode";

function memStorage(initial: Record<string, string> = {}) {
  const data = { ...initial };
  return {
    data,
    get: async (k: string) => data[k] ?? null,
    set: async (k: string, v: string) => void (data[k] = v),
  };
}

describe("localMode", () => {
  test("defaults off and loads the saved choice", async () => {
    const m = createLocalMode(memStorage({ "swarm.localOnly": "1" }));
    expect(m.get()).toBe(false);
    await m.load();
    expect(m.get()).toBe(true);
  });

  test("setting it persists, notifies, and arms the network guard", async () => {
    const s = memStorage();
    const m = createLocalMode(s);
    const seen: boolean[] = [];
    m.subscribe((v) => seen.push(v));
    await m.set(true);
    expect(seen).toEqual([true]);
    expect(s.data["swarm.localOnly"]).toBe("1");
    expect(() => m.guard().checkUrl("wss://swarm.example.com/ws")).toThrow(/local-only/);
    await m.set(false);
    expect(() => m.guard().checkUrl("wss://swarm.example.com/ws")).not.toThrow();
  });

  test("setting the same value again does not notify", async () => {
    const m = createLocalMode(memStorage());
    let n = 0;
    m.subscribe(() => n++);
    await m.set(false);
    expect(n).toBe(0);
  });

  test("a storage failure keeps the in-memory choice", async () => {
    const m = createLocalMode({
      get: async () => {
        throw new Error("disk");
      },
      set: async () => {
        throw new Error("disk");
      },
    });
    await m.load();
    await m.set(true);
    expect(m.get()).toBe(true);
  });
});
