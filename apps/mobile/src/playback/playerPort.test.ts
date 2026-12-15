/// <reference types="bun" />
import { describe, expect, test } from "bun:test";

import { FakeBackend } from "./FakeBackend";
import { PlayerPort } from "./PlayerPort";

function setup() {
  const backend = new FakeBackend();
  const port = new PlayerPort(backend);
  return { backend, port };
}

describe("PlayerPort delegation", () => {
  test("forwards load with its options", async () => {
    const { backend, port } = setup();
    expect(await port.load("https://x/a.wav", { downloadFirst: true })).toBe(true);
    expect(backend.callsOf("load")[0]?.args).toEqual([
      "https://x/a.wav",
      { downloadFirst: true },
    ]);
  });

  test("forwards play, pause, rate and position reads", async () => {
    const { backend, port } = setup();
    await port.load("u");
    port.play();
    port.setRate(1.0005);
    backend.positionMs = 1234;
    expect(backend.callsOf("play")).toHaveLength(1);
    expect(backend.rate).toBe(1.0005);
    expect(port.getPositionMs()).toBe(1234);
    port.pause();
    expect(backend.callsOf("pause")).toHaveLength(1);
  });

  test("reports latency, null stays null", () => {
    const { backend, port } = setup();
    backend.latencyMs = 12;
    expect(port.getOutputLatencyMs()).toBe(12);
    backend.latencyMs = null;
    expect(port.getOutputLatencyMs()).toBeNull();
  });

  test("works with any backend class passed to the constructor", async () => {
    class OtherBackend extends FakeBackend {
      override getPositionMs(): number {
        return 42;
      }
    }
    const port = new PlayerPort(new OtherBackend());
    expect(port.getPositionMs()).toBe(42);
  });
});

describe("PlayerPort intent tracking", () => {
  test("play and pause set the intended state", async () => {
    const { port } = setup();
    await port.load("u");
    expect(port.isPlayIntended).toBe(false);
    port.play();
    expect(port.isPlayIntended).toBe(true);
    port.pause();
    expect(port.isPlayIntended).toBe(false);
  });

  test("a system pause does not change intent", async () => {
    const { backend, port } = setup();
    await port.load("u");
    port.play();
    backend.emit({ playing: false }); // e.g. phone call
    expect(port.isPlayIntended).toBe(true);
  });

  test("status listeners see whether each change was intended", async () => {
    const { backend, port } = setup();
    const seen: Array<{ playing: boolean; intended: boolean }> = [];
    port.onStatus((s, intended) => seen.push({ playing: s.playing, intended }));
    await port.load("u");
    port.play();
    backend.emit({ playing: false });
    expect(seen.at(-2)).toEqual({ playing: true, intended: true });
    expect(seen.at(-1)).toEqual({ playing: false, intended: true });
  });
});

describe("PlayerPort status", () => {
  test("drops duplicate statuses", async () => {
    const { backend, port } = setup();
    let n = 0;
    port.onStatus(() => n++);
    await port.load("u");
    const base = n;
    backend.emit();
    backend.emit();
    expect(n).toBe(base);
    backend.emit({ positionMs: 10 });
    expect(n).toBe(base + 1);
  });

  test("unsubscribe stops delivery", async () => {
    const { backend, port } = setup();
    let n = 0;
    const off = port.onStatus(() => n++);
    off();
    await port.load("u");
    backend.emit({ positionMs: 5 });
    expect(n).toBe(0);
  });
});

describe("PlayerPort seeking", () => {
  test("clamps to [0, duration]", async () => {
    const { backend, port } = setup();
    backend.durationMs = 5000;
    await port.load("u");
    await port.seekToMs(-50);
    await port.seekToMs(9000);
    expect(backend.callsOf("seekToMs").map((c) => c.args[0])).toEqual([0, 5000]);
  });

  test("does not clamp the upper bound when duration is unknown", async () => {
    const { backend, port } = setup();
    backend.durationMs = 0;
    await port.load("u");
    await port.seekToMs(9000);
    expect(backend.callsOf("seekToMs")[0]?.args[0]).toBe(9000);
  });

  test("rejects non-finite positions", async () => {
    const { backend, port } = setup();
    await port.load("u");
    await port.seekToMs(Number.NaN);
    expect(backend.callsOf("seekToMs")).toHaveLength(0);
  });
});

describe("PlayerPort dispose", () => {
  test("is idempotent and disposes the backend once", () => {
    const { backend, port } = setup();
    port.dispose();
    port.dispose();
    expect(backend.callsOf("dispose")).toHaveLength(1);
  });

  test("calls after dispose are no-ops and never throw", async () => {
    const { backend, port } = setup();
    port.dispose();
    port.play();
    port.pause();
    port.setRate(1);
    await port.seekToMs(10);
    expect(await port.load("u")).toBe(false);
    expect(backend.callsOf("play")).toHaveLength(0);
    expect(backend.callsOf("load")).toHaveLength(0);
  });
});

describe("PlayerPort errors", () => {
  test("a backend throw becomes an error event, not an exception", async () => {
    const { backend, port } = setup();
    const errors: string[] = [];
    port.onError((e) => errors.push(e.message));
    await port.load("u");
    backend.failNext = { method: "play", error: new Error("boom") };
    expect(() => port.play()).not.toThrow();
    expect(errors).toEqual(["boom"]);
  });

  test("a failed load resolves false and reports the error", async () => {
    const { backend, port } = setup();
    const errors: string[] = [];
    port.onError((e) => errors.push(e.message));
    backend.failNext = { method: "load", error: new Error("404") };
    expect(await port.load("u")).toBe(false);
    expect(errors).toEqual(["404"]);
  });

  test("a status carrying an error is surfaced too", async () => {
    const { backend, port } = setup();
    const errors: string[] = [];
    port.onError((e) => errors.push(e.message));
    backend.emit({ error: "decoder failed" });
    expect(errors).toEqual(["decoder failed"]);
  });
});

describe("PlayerPort getStatus", () => {
  test("is null until the backend reports, then the latest status", async () => {
    const { backend, port } = setup();
    expect(port.getStatus()).toBeNull();
    await port.load("u");
    expect(port.getStatus()?.isLoaded).toBe(true);
    backend.emit({ isBuffering: true });
    expect(port.getStatus()?.isBuffering).toBe(true);
  });
});
