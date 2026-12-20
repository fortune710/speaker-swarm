/// <reference types="bun" />
import { beforeEach, describe, expect, test } from "bun:test";

import type { NowPlaying } from "../../modules/swarm-audio";
import { SystemCapture, type CaptureApi, type CaptureState } from "../capture/SystemCapture";
import { NowPlayingTracker } from "../nowplaying/NowPlayingTracker";
import { FakeTimers } from "../playback/FakeTimers";
import { HostSession } from "./HostSession";
import { LiveStreamHost } from "./LiveStreamHost";

interface Json {
  type: string;
  [k: string]: unknown;
}

function setup(opts: { supported?: boolean } = {}) {
  const timers = new FakeTimers();
  const json: Json[] = [];
  const bin: Uint8Array[] = [];
  const handlers = new Set<(m: Json) => void>();
  let onFrame: ((b: Uint8Array, n: number) => void) | null = null;
  let onState: ((s: CaptureState) => void) | null = null;
  let onError: ((m: string) => void) | null = null;
  let startError: Error | null = null;
  const api: CaptureApi = {
    supported: () => opts.supported ?? true,
    async start() {
      if (startError) throw startError;
    },
    async stop() {},
    nowMs: () => 0,
    onFrame: (l) => ((onFrame = l), () => void (onFrame = null)),
    onState: (l) => ((onState = l), () => void (onState = null)),
    onWarning: () => () => {},
    onError: (l) => ((onError = l), () => void (onError = null)),
  };
  const controls: string[] = [];
  const now: NowPlaying = { title: "T", artist: "A", album: "", artwork: null, playing: true, sourceApp: "Spotify" };
  const tracker = new NowPlayingTracker({
    api: { current: async () => now, control: async (c) => (controls.push(c), true) },
    timers,
    onChange: () => {},
  });
  const uploads: unknown[] = [];
  const host = new LiveStreamHost({
    transport: { sendJson: (m) => json.push(m as Json), sendBinary: (d) => bin.push(d) },
    encoder: { encode: (s) => new Uint8Array(s.length * 2) },
    newId: () => "s1",
  });
  const session = new HostSession({
    send: (m) => json.push(m as unknown as Json),
    onMessage: (h) => (handlers.add(h as never), () => void handlers.delete(h as never)),
    live: host,
    capture: new SystemCapture({ api, hostNowMs: () => timers.now }),
    nowPlaying: tracker,
    hostNowMs: () => timers.now,
    upload: async (f) => (uploads.push(f), { assetId: "as1" }),
    fileLeadMs: 2000,
  });
  const states: ReturnType<HostSession["getState"]>[] = [];
  session.subscribe((s) => states.push(s));
  return {
    session,
    json,
    bin,
    timers,
    uploads,
    states,
    tracker,
    controls,
    frame: (n = 3840) => onFrame?.(new Uint8Array(n), 0),
    capState: (s: CaptureState) => onState?.(s),
    captureError: (m: string) => onError?.(m),
    failStart: (e: Error) => void (startError = e),
    deliver: (m: Json) => handlers.forEach((h) => h(m)),
  };
}

let t: ReturnType<typeof setup>;
beforeEach(() => {
  t = setup();
});

describe("HostSession: system audio", () => {
  test("announces the stream before capture, then relays frames", async () => {
    await t.session.startSystemAudio();
    expect(t.json[0]).toMatchObject({ type: "stream.start", sourceKind: "system-audio", codec: "pcm" });
    t.frame();
    expect(t.bin.length).toBe(1);
    expect(t.session.getState()).toMatchObject({ source: "system-audio", live: true });
  });

  test("now-playing is polled only while on system audio", async () => {
    await t.session.startSystemAudio();
    expect(t.timers.pendingCount()).toBeGreaterThan(0);
    await t.session.stop();
    expect(t.timers.pendingCount()).toBe(0);
  });

  test("stop ends the stream with host-stopped and resets state", async () => {
    await t.session.startSystemAudio();
    await t.session.stop();
    expect(t.json.at(-1)).toMatchObject({ type: "stream.stop", reason: "host-stopped" });
    expect(t.session.getState()).toMatchObject({ source: null, live: false, level: 0 });
  });

  test("capture states and the permission prompt reach the UI state", async () => {
    await t.session.startSystemAudio();
    t.capState("needs-permission");
    expect(t.session.getState().captureState).toBe("needs-permission");
  });

  test("a terminal capture error ends the stream with error and shows the reason", async () => {
    await t.session.startSystemAudio();
    t.captureError("projection revoked");
    expect(t.json.at(-1)).toMatchObject({ type: "stream.stop", reason: "error" });
    expect(t.session.getState()).toMatchObject({ error: "projection revoked", live: false, source: null });
  });

  test("a declined consent prompt ends the stream and says so", async () => {
    t.failStart(new Error("User denied screen capture"));
    await t.session.startSystemAudio();
    expect(t.json.at(-1)).toMatchObject({ type: "stream.stop" });
    expect(t.session.getState()).toMatchObject({ live: false, source: null, error: "User denied screen capture" });
  });

  test("unsupported devices report it without announcing a stream", async () => {
    const u = setup({ supported: false });
    await u.session.startSystemAudio();
    expect(u.json.some((m) => m.type === "stream.start")).toBe(false);
    expect(u.session.getState().error).toMatch(/not supported/i);
  });

  test("the playout delay can be changed live and is clamped; node stats can raise it", async () => {
    await t.session.startSystemAudio();
    t.session.setDelay(900);
    expect(t.json.at(-1)).toMatchObject({ type: "stream.config", playoutDelayMs: 500 });
    t.session.setDelay(200);
    t.deliver({ type: "stream.stats", streamId: "s1", recommendedDelayMs: 320 });
    expect(t.session.getState().playoutDelayMs).toBe(320);
  });
});

describe("HostSession: local file", () => {
  const file = { uri: "file:///a.mp3", name: "a.mp3", mime: "audio/mpeg" };

  test("uploads, then starts the room together a short lead from now", async () => {
    await t.session.playFile(file);
    expect(t.uploads).toEqual([file]);
    expect(t.json.at(-1)).toEqual({
      type: "transport.play",
      assetId: "as1",
      hostTimeMs: t.timers.now + 2000,
      positionMs: 0,
    });
    expect(t.session.getState()).toMatchObject({ source: "file", playing: true, fileName: "a.mp3" });
  });

  test("playing a file ends a live system-audio stream first", async () => {
    await t.session.startSystemAudio();
    await t.session.playFile(file);
    const types = t.json.map((m) => m.type);
    expect(types.indexOf("stream.stop")).toBeLessThan(types.indexOf("transport.play"));
  });

  test("starting system audio pauses a playing file", async () => {
    await t.session.playFile(file);
    await t.session.startSystemAudio();
    expect(t.json.some((m) => m.type === "transport.pause")).toBe(true);
    expect(t.session.getState().source).toBe("system-audio");
  });

  test("pause and resume keep the position", async () => {
    await t.session.playFile(file);
    t.timers.advance(5000); // 3 s of audio have played (2 s lead)
    t.session.pause();
    expect(t.json.at(-1)).toMatchObject({ type: "transport.pause", positionMs: 3000 });
    t.session.resume();
    expect(t.json.at(-1)).toMatchObject({ type: "transport.play", assetId: "as1", positionMs: 3000 });
  });

  test("an upload failure is shown and nothing is played", async () => {
    const u = setup();
    const s2 = new HostSession({
      send: (m) => u.json.push(m as unknown as Json),
      onMessage: () => () => {},
      live: new LiveStreamHost({ transport: { sendJson: () => {}, sendBinary: () => {} }, encoder: { encode: () => new Uint8Array() } }),
      capture: new SystemCapture({ api: { supported: () => true, start: async () => {}, stop: async () => {}, nowMs: () => 0, onFrame: () => () => {}, onState: () => () => {}, onWarning: () => () => {}, onError: () => () => {} }, hostNowMs: () => 0 }),
      nowPlaying: u.tracker,
      hostNowMs: () => 0,
      upload: async () => {
        throw new Error("upload failed: FORBIDDEN");
      },
      fileLeadMs: 2000,
    });
    await s2.playFile(file);
    expect(s2.getState().error).toMatch(/FORBIDDEN/);
    expect(u.json.some((m) => m.type === "transport.play")).toBe(false);
  });
});

describe("HostSession: surround and dispose", () => {
  test("surround settings go out as surround.set with only the fields given", () => {
    t.session.setSurround({ enabled: true, presetId: "room_orbit" });
    expect(t.json.at(-1)).toEqual({ type: "surround.set", enabled: true, presetId: "room_orbit" });
  });

  test("dispose ends everything and is safe twice", async () => {
    await t.session.startSystemAudio();
    t.session.dispose();
    expect(t.json.at(-1)).toMatchObject({ type: "stream.stop", reason: "host-stopped" });
    expect(() => t.session.dispose()).not.toThrow();
    expect(t.timers.pendingCount()).toBe(0);
  });
});

describe("transport controls", () => {
  test("restart replays the file from the start for everyone", async () => {
    await t.session.playFile({ uri: "file:///a.mp3", name: "a.mp3", mime: "audio/mpeg" });
    t.session.pause();
    t.json.length = 0;
    t.session.restart();
    expect(t.json).toEqual([expect.objectContaining({ type: "transport.play", assetId: "as1", positionMs: 0 })]);
    expect(t.session.getState().playing).toBe(true);
  });

  test("restart does nothing without a file", () => {
    t.session.restart();
    expect(t.json).toEqual([]);
  });

  test("position follows the host clock while a file plays and freezes when paused", async () => {
    await t.session.playFile({ uri: "file:///a.mp3", name: "a.mp3", mime: "audio/mpeg" });
    expect(t.session.position()).toBe(0); // the start is scheduled 2 s ahead
    t.timers.now += 5000;
    expect(t.session.position()).toBe(3000);
    t.session.pause();
    const frozen = t.session.position();
    t.timers.now += 4000;
    expect(t.session.position()).toBe(frozen);
  });

  test("controlOs passes play/pause, next and previous to the phone's player", async () => {
    await t.session.startSystemAudio();
    await t.session.controlOs("playPause");
    await t.session.controlOs("next");
    await t.session.controlOs("previous");
    expect(t.controls).toEqual(["playPause", "next", "previous"]);
  });
});
