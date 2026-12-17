/// <reference types="bun" />
import { describe, expect, test } from "bun:test";

import { createNativeMic, type NativeMicApi } from "./nativeMic";

function fakeApi() {
  let listener: ((c: { samples: ArrayLike<number>; hostTimeMs: number }) => void) | null = null;
  const calls: string[] = [];
  let fail: Error | null = null;
  const api: NativeMicApi = {
    async start() {
      calls.push("start");
      if (fail) throw fail;
      return { sampleRate: 48_000, constraintsHonored: true };
    },
    stop: () => void calls.push("stop"),
    onChunk(l) {
      listener = l;
      return () => {
        listener = null;
        calls.push("unsubscribe");
      };
    },
  };
  return {
    api,
    calls,
    deliver: (c: { samples: ArrayLike<number>; hostTimeMs: number }) => listener?.(c),
    hasListener: () => listener !== null,
    failStart: (e: Error) => void (fail = e),
  };
}

describe("createNativeMic", () => {
  test("asks for permission first and never starts the native mic when it is refused", async () => {
    const f = fakeApi();
    const mic = createNativeMic({ api: f.api, requestPermission: async () => false, nativeToHostMs: (n) => n });
    await expect(mic.start()).rejects.toMatchObject({ code: "denied" });
    expect(f.calls).toEqual([]);
  });

  test("start returns the native result; chunks arrive as Float32Array on the host clock", async () => {
    const f = fakeApi();
    const mic = createNativeMic({ api: f.api, requestPermission: async () => true, nativeToHostMs: (n) => n + 1000 });
    const got: [Float32Array, number][] = [];
    mic.onChunk((s, t) => got.push([s, t]));
    await expect(mic.start()).resolves.toEqual({ sampleRate: 48_000, constraintsHonored: true });
    f.deliver({ samples: [0.1, -0.2], hostTimeMs: 5 });
    expect(got).toHaveLength(1);
    expect(got[0]![0]).toBeInstanceOf(Float32Array);
    expect(Array.from(got[0]![0]).map((v) => Math.round(v * 10))).toEqual([1, -2]);
    expect(got[0]![1]).toBe(1005);
  });

  test("stop releases the native mic and the event subscription", async () => {
    const f = fakeApi();
    const mic = createNativeMic({ api: f.api, requestPermission: async () => true, nativeToHostMs: (n) => n });
    await mic.start();
    mic.stop();
    expect(f.calls).toContain("stop");
    expect(f.hasListener()).toBe(false);
  });

  test("a native start failure leaves nothing subscribed and the mic stopped", async () => {
    const f = fakeApi();
    f.failStart(new Error("source busy"));
    const mic = createNativeMic({ api: f.api, requestPermission: async () => true, nativeToHostMs: (n) => n });
    await expect(mic.start()).rejects.toThrow("source busy");
    expect(f.hasListener()).toBe(false);
    expect(f.calls.at(-1)).toBe("stop");
  });

  test("chunks after stop are dropped", async () => {
    const f = fakeApi();
    const mic = createNativeMic({ api: f.api, requestPermission: async () => true, nativeToHostMs: (n) => n });
    let n = 0;
    mic.onChunk(() => n++);
    await mic.start();
    mic.stop();
    f.deliver({ samples: [0], hostTimeMs: 1 });
    expect(n).toBe(0);
  });
});
