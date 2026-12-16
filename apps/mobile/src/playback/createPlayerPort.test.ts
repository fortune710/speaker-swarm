/// <reference types="bun" />
import { describe, expect, mock, test } from "bun:test";

mock.module("expo-audio", () => ({ createAudioPlayer: () => ({}) }));
mock.module("../../modules/swarm-audio", () => ({
  getOutputLatencyMs: () => 7,
  // Native player surface absent: constructing the default native engine must fail.
  nativePlayer: null,
}));

const { createPlayerPort } = await import("./createPlayerPort");
const { PlayerPort } = await import("./PlayerPort");
const { FakeBackend } = await import("./FakeBackend");
const { ExpoAudioBackend } = await import("./ExpoAudioBackend");

describe("createPlayerPort", () => {
  test("defaults to a PlayerPort over ExpoAudioBackend", () => {
    const { port, backendKind } = createPlayerPort();
    expect(port).toBeInstanceOf(PlayerPort);
    expect(backendKind).toBe("expo-audio");
    expect(port.getOutputLatencyMs()).toBe(7);
  });

  test("an explicit backend class is used as-is (swap by passing a class)", () => {
    const { port, backendKind } = createPlayerPort({ backend: FakeBackend });
    expect(backendKind).toBe("custom");
    expect(port.getOutputLatencyMs()).toBe(0);
  });

  test("falls back to expo-audio when the preferred backend throws on init", () => {
    class Broken extends FakeBackend {
      constructor() {
        super();
        throw new Error("native init failed");
      }
    }
    const reports: string[] = [];
    const { port, backendKind } = createPlayerPort({
      backend: Broken,
      fallback: ExpoAudioBackend,
      onFallback: (e) => reports.push(e.message),
    });
    expect(backendKind).toBe("fallback");
    expect(reports).toEqual(["native init failed"]);
    expect(port).toBeInstanceOf(PlayerPort);
  });

  test("throws when the backend fails and there is no fallback", () => {
    class Broken extends FakeBackend {
      constructor() {
        super();
        throw new Error("nope");
      }
    }
    expect(() => createPlayerPort({ backend: Broken })).toThrow("nope");
  });

  test("preferNative uses the native engine when the module provides it", async () => {
    const { createFakeNativePlayer } = await import("../testing/fakeNativePlayer");
    const { NativeBackend } = await import("./NativeBackend");
    const native = createFakeNativePlayer();
    const { port, backendKind } = createPlayerPort({
      backend: class extends NativeBackend {
        constructor() {
          super({ native });
        }
      },
      fallback: ExpoAudioBackend,
    });
    expect(backendKind).toBe("custom");
    native.setLatencyMs(31);
    expect(port.getOutputLatencyMs()).toBe(31);
  });

  test("native: true falls back to expo-audio and reports why when the module has no player", () => {
    const reports: string[] = [];
    const { backendKind } = createPlayerPort({ native: true, onFallback: (e) => reports.push(e.message) });
    expect(backendKind).toBe("fallback");
    expect(reports[0]).toMatch(/native player/i);
  });
});
