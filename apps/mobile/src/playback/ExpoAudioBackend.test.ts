/// <reference types="bun" />
import { beforeEach, describe, expect, mock, test } from "bun:test";

import { runPlayerBackendContract } from "./playerBackendContract";

type Listener = (s: Record<string, unknown>) => void;

class MockPlayer {
  currentTime = 0;
  duration = 60;
  playing = false;
  listeners = new Set<Listener>();
  calls: Array<{ method: string; args: unknown[] }> = [];
  removed = 0;
  constructor(public source: unknown, public options: Record<string, unknown>) {}
  status(o: Record<string, unknown> = {}) {
    return {
      currentTime: this.currentTime,
      duration: this.duration,
      playing: this.playing,
      isLoaded: true,
      isBuffering: false,
      didJustFinish: false,
      ...o,
    };
  }
  emit(o: Record<string, unknown> = {}) {
    for (const l of [...this.listeners]) l(this.status(o));
  }
  addListener(_e: string, l: Listener) {
    this.listeners.add(l);
    return { remove: () => this.listeners.delete(l) };
  }
  play() {
    this.calls.push({ method: "play", args: [] });
    this.playing = true;
    this.emit();
  }
  pause() {
    this.calls.push({ method: "pause", args: [] });
    this.playing = false;
    this.emit();
  }
  async seekTo(...args: unknown[]) {
    this.calls.push({ method: "seekTo", args });
    this.currentTime = args[0] as number;
    this.emit();
  }
  setPlaybackRate(...args: unknown[]) {
    this.calls.push({ method: "setPlaybackRate", args });
  }
  setActiveForLockScreen(...args: unknown[]) {
    this.calls.push({ method: "setActiveForLockScreen", args });
  }
  clearLockScreenControls() {
    this.calls.push({ method: "clearLockScreenControls", args: [] });
  }
  remove() {
    this.removed++;
    this.listeners.clear();
  }
}

let players: MockPlayer[] = [];
let autoLoad = true;

mock.module("expo-audio", () => ({
  createAudioPlayer: (source: unknown, options: Record<string, unknown>) => {
    const p = new MockPlayer(source, options);
    players.push(p);
    if (autoLoad) queueMicrotask(() => p.emit({ isLoaded: true }));
    return p;
  },
}));

const { ExpoAudioBackend } = await import("./ExpoAudioBackend");

beforeEach(() => {
  players = [];
  autoLoad = true;
});

const tick = () => new Promise<void>((r) => setTimeout(r, 0));

runPlayerBackendContract("ExpoAudioBackend (mocked expo-audio)", () => new ExpoAudioBackend(), tick);

describe("ExpoAudioBackend mapping", () => {
  test("creates the player with sync-friendly options", async () => {
    const b = new ExpoAudioBackend();
    await b.load("https://x/a.wav", { downloadFirst: true, keepAudioSessionActive: true });
    expect(players[0]?.source).toBe("https://x/a.wav");
    expect(players[0]?.options).toMatchObject({
      downloadFirst: true,
      keepAudioSessionActive: true,
      updateInterval: 100,
    });
  });

  test("defaults: keepAudioSessionActive on, 100 ms updates", async () => {
    const b = new ExpoAudioBackend();
    await b.load("u");
    expect(players[0]?.options).toMatchObject({
      keepAudioSessionActive: true,
      updateInterval: 100,
    });
  });

  test("seekToMs converts to seconds with zero tolerance", async () => {
    const b = new ExpoAudioBackend();
    await b.load("u");
    await b.seekToMs(2500);
    expect(players[0]?.calls.find((c) => c.method === "seekTo")?.args).toEqual([2.5, 0, 0]);
  });

  test("position and duration are reported in ms", async () => {
    const b = new ExpoAudioBackend();
    await b.load("u");
    players[0]!.currentTime = 3.25;
    players[0]!.duration = 120;
    expect(b.getPositionMs()).toBe(3250);
    expect(b.getDurationMs()).toBe(120000);
  });

  test("statuses are converted to ms", async () => {
    const b = new ExpoAudioBackend();
    const seen: number[] = [];
    b.onStatus((s) => seen.push(s.positionMs));
    await b.load("u");
    players[0]!.currentTime = 1.5;
    players[0]!.emit();
    expect(seen.at(-1)).toBe(1500);
  });

  test("setRate calls setPlaybackRate and is read back", async () => {
    const b = new ExpoAudioBackend();
    await b.load("u");
    b.setRate(0.999);
    expect(players[0]?.calls.find((c) => c.method === "setPlaybackRate")?.args[0]).toBe(0.999);
    expect(b.getRate()).toBe(0.999);
  });

  test("lock screen: set and clear", async () => {
    const b = new ExpoAudioBackend();
    await b.load("u");
    b.setLockScreen({ title: "Room ABCD", artist: "Swarm Speaker", isLiveStream: true });
    const set = players[0]?.calls.find((c) => c.method === "setActiveForLockScreen");
    expect(set?.args[0]).toBe(true);
    expect(set?.args[1]).toEqual({ title: "Room ABCD", artist: "Swarm Speaker" });
    expect(set?.args[2]).toMatchObject({ isLiveStream: true });
    b.setLockScreen(null);
    expect(players[0]?.calls.some((c) => c.method === "clearLockScreenControls")).toBe(true);
  });

  test("latency comes from the injected provider; null stays null", () => {
    expect(new ExpoAudioBackend({ latencyProvider: () => 18 }).getOutputLatencyMs()).toBe(18);
    expect(new ExpoAudioBackend({ latencyProvider: () => null }).getOutputLatencyMs()).toBeNull();
    expect(new ExpoAudioBackend().getOutputLatencyMs()).toBeNull();
  });

  test("load rejects when the player reports an error", async () => {
    autoLoad = false;
    const b = new ExpoAudioBackend();
    const p = b.load("u");
    players[0]!.emit({ isLoaded: false, error: "404" });
    await expect(p).rejects.toThrow("404");
  });

  test("load rejects on timeout", async () => {
    autoLoad = false;
    const b = new ExpoAudioBackend({ loadTimeoutMs: 20 });
    await expect(b.load("u")).rejects.toThrow(/timed out/i);
  });

  test("loading again replaces and removes the previous player", async () => {
    const b = new ExpoAudioBackend();
    await b.load("a");
    await b.load("b");
    expect(players[0]?.removed).toBe(1);
    expect(players).toHaveLength(2);
  });

  test("dispose removes the player and clears lock screen; calls before load are safe", async () => {
    const b = new ExpoAudioBackend();
    expect(() => {
      b.play();
      b.pause();
      b.setRate(1);
    }).not.toThrow();
    expect(b.getPositionMs()).toBe(0);
    await b.load("u");
    b.dispose();
    expect(players[0]?.removed).toBe(1);
    expect(players[0]?.calls.some((c) => c.method === "clearLockScreenControls")).toBe(true);
  });

  test("passes mediaServicesDidReset through", async () => {
    const b = new ExpoAudioBackend();
    const seen: Array<boolean | undefined> = [];
    b.onStatus((s) => seen.push(s.mediaServicesDidReset));
    await b.load("u");
    players[0]!.emit({ mediaServicesDidReset: true });
    expect(seen.at(-1)).toBe(true);
  });
});
