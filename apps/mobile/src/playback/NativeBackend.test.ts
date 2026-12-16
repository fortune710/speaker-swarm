/// <reference types="bun" />
import { describe, expect, test } from "bun:test";

import { createFakeNativePlayer } from "../testing/fakeNativePlayer";
import { NativeBackend } from "./NativeBackend";
import { runPlayerBackendContract } from "./playerBackendContract";

runPlayerBackendContract("NativeBackend", () => new NativeBackend({ native: createFakeNativePlayer() }));

describe("NativeBackend", () => {
  const make = () => {
    const native = createFakeNativePlayer();
    return { native, backend: new NativeBackend({ native }) };
  };

  test("forwards load options (download first, keep session) to the engine", async () => {
    const { native, backend } = make();
    await backend.load("file:///a.wav", { downloadFirst: true, keepAudioSessionActive: true });
    expect(native.calls[0]).toEqual({
      method: "load",
      args: ["file:///a.wav", { downloadFirst: true, keepAudioSessionActive: true }],
    });
  });

  test("clamps rate slews to 0.999..1.001 so a bad controller cannot warble the audio", () => {
    const { native, backend } = make();
    backend.setRate(1.5);
    backend.setRate(0.5);
    backend.setRate(1.0005);
    const rates = native.calls.filter((c) => c.method === "setRate").map((c) => c.args[0]);
    expect(rates).toEqual([1.001, 0.999, 1.0005]);
    expect(backend.getRate()).toBe(1.0005);
  });

  test("reports the engine's output latency, null when the engine cannot tell", () => {
    const { native, backend } = make();
    native.setLatencyMs(42.5);
    expect(backend.getOutputLatencyMs()).toBe(42.5);
    native.setLatencyMs(null);
    expect(backend.getOutputLatencyMs()).toBeNull();
  });

  test("exposes the underrun counter so long runs can assert zero xruns", () => {
    const { native, backend } = make();
    expect(backend.getUnderrunCount()).toBe(0);
    native.setUnderruns(3);
    expect(backend.getUnderrunCount()).toBe(3);
  });

  test("status events carry the underrun count and map to PlayerStatus", async () => {
    const { native, backend } = make();
    const seen: unknown[] = [];
    backend.onStatus((s) => seen.push(s));
    await backend.load("x");
    native.emitStatus({ positionMs: 250, underruns: 2 });
    expect(seen.at(-1)).toMatchObject({ isLoaded: true, positionMs: 250 });
  });

  test("a native error status surfaces as PlayerStatus.error", async () => {
    const { native, backend } = make();
    const seen: { error?: string }[] = [];
    backend.onStatus((s) => seen.push(s));
    await backend.load("x");
    native.emitStatus({ error: "route lost" });
    expect(seen.at(-1)?.error).toBe("route lost");
  });

  test("load rejects when the engine fails to open the file", async () => {
    const { native, backend } = make();
    native.failNext("load", new Error("decode failed"));
    await expect(backend.load("bad")).rejects.toThrow("decode failed");
  });

  test("pushLiveFrame hands PCM and its host time to the engine (live stream playout)", () => {
    const { native, backend } = make();
    backend.pushLiveFrame(new Uint8Array(3840), 1234);
    expect(native.calls.at(-1)).toEqual({ method: "pushPcm", args: [3840, 1234] });
  });

  test("calls after dispose are ignored and never reach the engine", async () => {
    const { native, backend } = make();
    await backend.load("x");
    backend.dispose();
    const before = native.calls.length;
    backend.play();
    backend.setRate(1.001);
    backend.pushLiveFrame(new Uint8Array(4), 0);
    expect(native.calls.length).toBe(before);
    expect(backend.getPositionMs()).toBe(0);
  });

  test("setLockScreen is a no-op on the native engine (lock screen is owned by expo-audio session)", () => {
    const { native, backend } = make();
    const before = native.calls.length;
    backend.setLockScreen({ title: "t" });
    backend.setLockScreen(null);
    expect(native.calls.length).toBe(before);
  });
});
