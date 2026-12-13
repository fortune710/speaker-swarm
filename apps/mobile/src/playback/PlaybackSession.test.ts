/// <reference types="bun" />
import { describe, expect, test } from "bun:test";

import { AssetStore } from "./AssetStore";
import { FakeBackend } from "./FakeBackend";
import { FakeTimers } from "./FakeTimers";
import { PlaybackSession, type PlaybackState } from "./PlaybackSession";
import { PlayerPort } from "./PlayerPort";
import { ScheduleResolver } from "./ScheduleResolver";

const OFFSET = 5000; // host = local + OFFSET
const flush = () => new Promise<void>((r) => setTimeout(r, 0));

function setup(opts: { failLoad?: boolean; confident?: () => boolean } = {}) {
  let audioResets = 0;
  const timers = new FakeTimers();
  const backends: FakeBackend[] = [];
  const sent: Array<Record<string, unknown>> = [];
  const states: PlaybackState[] = [];
  const clock = {
    hostToLocal: (h: number) => h - OFFSET,
    localToHost: (l: number) => l + OFFSET,
  };
  const resolver = new ScheduleResolver({ clock });
  const assets = new AssetStore({
    createPlayer: () => {
      const b = new FakeBackend();
      b.durationMs = 60_000;
      if (opts.failLoad) b.failNext = { method: "load", error: new Error("404 Not Found") };
      backends.push(b);
      return new PlayerPort(b);
    },
    now: () => timers.now,
  });
  const session = new PlaybackSession({
    assets,
    resolver,
    now: () => timers.now,
    timers,
    send: (m) => sent.push(m as Record<string, unknown>),
    isClockConfident: opts.confident ?? (() => true),
    onChange: (s) => states.push(s),
    lockScreen: { title: "Swarm Speaker", artist: "Room ABCD" },
    onAudioReset: () => audioResets++,
  });
  const load = async (id = "a1") => {
    session.handleMessage({ type: "asset.load", assetId: id, url: `https://x/${id}.wav` });
    await flush();
  };
  /** host time `leadMs` from now */
  const hostIn = (leadMs: number) => timers.now + OFFSET + leadMs;
  const play = async (leadMs: number, positionMs = 0, assetId = "a1") => {
    session.handleMessage({
      type: "transport.play",
      assetId,
      hostTimeMs: hostIn(leadMs),
      positionMs,
    });
    await flush();
  };
  return {
    timers,
    backends,
    sent,
    states,
    session,
    resolver,
    assets,
    load,
    play,
    hostIn,
    audioResets: () => audioResets,
  };
}

const last = (t: ReturnType<typeof setup>) => t.states.at(-1);

describe("PlaybackSession: assets", () => {
  test("loads an asset and tells the host it is ready", async () => {
    const t = setup();
    await t.load();
    expect(t.sent).toEqual([{ type: "asset.ready", assetId: "a1", decodeMs: 0, bytes: 0 }]);
    expect(last(t)?.status).toBe("ready");
  });

  test("a failed load tells the host and goes to error without throwing", async () => {
    const t = setup({ failLoad: true });
    await t.load();
    expect(t.sent).toEqual([{ type: "asset.failed", assetId: "a1", reason: "404 Not Found" }]);
    expect(last(t)?.status).toBe("error");
  });

  test("a play for a failed asset stays in error and never plays", async () => {
    const t = setup({ failLoad: true });
    await t.load();
    await t.play(400);
    t.timers.advance(1000);
    expect(t.backends.every((b) => b.callsOf("play").length === 0)).toBe(true);
    expect(last(t)?.status).toBe("error");
  });

  test("loading the same asset twice downloads once", async () => {
    const t = setup();
    await t.load();
    await t.load();
    expect(t.backends).toHaveLength(1);
  });

  test("loading another asset while playing does not disturb playback", async () => {
    const t = setup();
    await t.load("a1");
    await t.play(0, 1000);
    const seeks = t.backends[0]!.callsOf("seekToMs").length;
    await t.load("a2");
    expect(t.backends[0]!.callsOf("seekToMs")).toHaveLength(seeks);
    expect(last(t)?.status).toBe("playing");
  });
});

describe("PlaybackSession: scheduled start", () => {
  test("pre-seeks, then plays exactly at the scheduled time", async () => {
    const t = setup();
    await t.load();
    await t.play(400, 2000);
    const b = t.backends[0]!;
    expect(b.callsOf("seekToMs")[0]?.args[0]).toBe(2000);
    expect(b.callsOf("play")).toHaveLength(0);
    t.timers.advance(399);
    expect(b.callsOf("play")).toHaveLength(0);
    t.timers.advance(1);
    expect(b.callsOf("play")).toHaveLength(1);
    await flush();
    expect(last(t)?.status).toBe("playing");
  });

  test("a host time already in the past starts now at the live position", async () => {
    const t = setup();
    await t.load();
    await t.play(-1000, 2000);
    const b = t.backends[0]!;
    expect(b.callsOf("seekToMs").at(-1)?.args[0]).toBe(3000);
    expect(b.callsOf("play")).toHaveLength(1);
  });

  test("a play before the asset is ready waits, then starts at the live position", async () => {
    const t = setup();
    await t.play(-1000, 0);
    expect(last(t)?.status).toBe("loading");
    t.timers.advance(2000);
    await t.load();
    const b = t.backends[0]!;
    expect(b.callsOf("seekToMs").at(-1)?.args[0]).toBe(3000);
    expect(b.callsOf("play")).toHaveLength(1);
  });

  test("two plays in a row: the first schedule is cancelled", async () => {
    const t = setup();
    await t.load();
    await t.play(400, 0);
    await t.play(1000, 500);
    const b = t.backends[0]!;
    t.timers.advance(400);
    expect(b.callsOf("play")).toHaveLength(0);
    t.timers.advance(600);
    expect(b.callsOf("play")).toHaveLength(1);
  });

  test("with an untrusted clock it waits; once the clock is good, resync starts it", async () => {
    let confident = false;
    const t = setup({ confident: () => confident });
    await t.load();
    await t.play(400, 2000);
    const b = t.backends[0]!;
    t.timers.advance(1000);
    expect(b.callsOf("play")).toHaveLength(0);
    expect(last(t)?.status).toBe("loading");
    confident = true;
    t.session.resync();
    await flush();
    t.timers.advance(400);
    await flush();
    expect(b.callsOf("play")).toHaveLength(1);
    expect(last(t)?.status).toBe("playing");
  });

  test("a late joiner snapshot starts at the live position", async () => {
    const t = setup();
    await t.load();
    t.session.handleMessage({
      type: "transport.state",
      playing: true,
      assetId: "a1",
      positionMs: 5000,
      hostTimeMs: t.timers.now + OFFSET - 3000,
    });
    await flush();
    expect(t.backends[0]!.callsOf("seekToMs").at(-1)?.args[0]).toBe(8000);
    expect(t.backends[0]!.callsOf("play")).toHaveLength(1);
  });
});

describe("PlaybackSession: pause, seek, replace", () => {
  test("pause stops playback, parks at the position and stops the drift loop", async () => {
    const t = setup();
    await t.load();
    await t.play(0, 0);
    expect(t.timers.pendingCount()).toBeGreaterThan(0);
    t.session.handleMessage({
      type: "transport.pause",
      hostTimeMs: t.hostIn(0),
      positionMs: 500,
    });
    await flush();
    const b = t.backends[0]!;
    expect(b.callsOf("pause").length).toBeGreaterThan(0);
    expect(b.callsOf("seekToMs").at(-1)?.args[0]).toBe(500);
    expect(t.timers.pendingCount()).toBe(0);
    expect(last(t)?.status).toBe("ready");
  });

  test("seek while playing jumps at the scheduled time and keeps playing", async () => {
    const t = setup();
    await t.load();
    await t.play(0, 0);
    t.session.handleMessage({
      type: "transport.seek",
      hostTimeMs: t.hostIn(400),
      positionMs: 20_000,
    });
    await flush();
    t.timers.advance(400);
    await flush();
    const b = t.backends[0]!;
    expect(b.callsOf("seekToMs").some((c) => c.args[0] === 20_000)).toBe(true);
    expect(last(t)?.status).toBe("playing");
  });

  test("switching to another asset pauses the old player first", async () => {
    const t = setup();
    await t.load("a1");
    await t.load("a2");
    await t.play(0, 0, "a1");
    await t.play(0, 0, "a2");
    expect(t.backends[0]!.callsOf("pause").length).toBeGreaterThan(0);
    expect(t.backends[1]!.callsOf("play")).toHaveLength(1);
    expect(last(t)?.assetId).toBe("a2");
  });

  test("past the end of the media it stops instead of playing", async () => {
    const t = setup();
    await t.load();
    await t.play(-1000, 70_000);
    const b = t.backends[0]!;
    expect(b.callsOf("play")).toHaveLength(0);
    expect(last(t)?.status).toBe("ready");
  });

  test("pause or seek with nothing loaded is ignored", async () => {
    const t = setup();
    t.session.handleMessage({ type: "transport.pause", hostTimeMs: t.hostIn(0), positionMs: 0 });
    t.session.handleMessage({ type: "transport.seek", hostTimeMs: t.hostIn(0), positionMs: 0 });
    await flush();
    expect(t.backends).toHaveLength(0);
    expect(t.states.every((s) => s.status === "idle")).toBe(true);
  });
});

describe("PlaybackSession: recovery and teardown", () => {
  test("resync re-seeks to the live position", async () => {
    const t = setup();
    await t.load();
    await t.play(0, 0);
    const b = t.backends[0]!;
    const before = b.callsOf("seekToMs").length;
    t.timers.advance(2000);
    t.session.resync();
    await flush();
    const seeks = b.callsOf("seekToMs");
    expect(seeks.length).toBeGreaterThan(before);
    expect(Number(seeks.at(-1)?.args[0])).toBeGreaterThanOrEqual(2000);
  });

  test("a player error moves the session to error", async () => {
    const t = setup();
    await t.load();
    await t.play(0, 0);
    t.backends[0]!.emit({ error: "decoder failed" });
    expect(last(t)?.status).toBe("error");
    expect(last(t)?.error).toBe("decoder failed");
  });

  test("dispose cancels timers, disposes players and ignores later messages", async () => {
    const t = setup();
    await t.load();
    await t.play(400, 0);
    t.session.dispose();
    t.timers.advance(5000);
    const b = t.backends[0]!;
    expect(b.callsOf("play")).toHaveLength(0);
    expect(b.disposed).toBeGreaterThanOrEqual(1);
    expect(t.timers.pendingCount()).toBe(0);
    const sent = t.sent.length;
    t.session.handleMessage({ type: "asset.load", assetId: "z", url: "u" });
    await flush();
    expect(t.sent).toHaveLength(sent);
    expect(t.backends).toHaveLength(1);
  });

  test("dispose while an asset is still downloading sends nothing", async () => {
    const t = setup();
    t.session.handleMessage({ type: "asset.load", assetId: "a1", url: "u" });
    t.session.dispose();
    await flush();
    expect(t.sent).toEqual([]);
  });
});

describe("PlaybackSession: skew readout", () => {
  test("reports drift about once a second, not on every sample", async () => {
    const t = setup();
    await t.load();
    await t.play(0, 2000);
    const b = t.backends[0]!;
    /** Advance one drift interval with the player `errMs` ahead of the timeline. */
    const step = (errMs: number) => {
      b.positionMs = t.resolver.expectedPositionMs(t.timers.now + 250) + errMs;
      b.emit();
      t.timers.advance(250);
    };
    step(5); // +250: inside the settle window after the start seek, no sample
    expect(last(t)?.skewMs).toBeNull();
    step(5); // +500: first sample is reported straight away
    expect(last(t)?.skewMs).toBeCloseTo(5, 0);
    const count = t.states.length;
    step(6); // +750
    step(6); // +1000
    step(6); // +1250: still inside the 1 s report interval
    expect(t.states).toHaveLength(count);
    step(6); // +1500
    expect(last(t)?.skewMs).toBeCloseTo(6, 0);
  });
});

describe("PlaybackSession: interruptions", () => {
  test("a system pause shows interrupted; the OS resume re-seeks to the live position", async () => {
    const t = setup();
    await t.load();
    await t.play(0, 0);
    const b = t.backends[0]!;
    b.emit({ playing: false }); // phone call
    expect(last(t)?.status).toBe("interrupted");

    t.timers.advance(3000);
    b.playing = true;
    b.emit({ playing: true }); // OS resumes from where it paused
    const seeksBefore = b.callsOf("seekToMs").length;
    t.timers.advance(100);
    await flush();
    const seeks = b.callsOf("seekToMs");
    expect(seeks.length).toBeGreaterThan(seeksBefore);
    expect(Number(seeks.at(-1)?.args[0])).toBeGreaterThanOrEqual(3000);
    expect(last(t)?.status).toBe("playing");
  });

  test("if the host paused during the interruption, resuming does not restart playback", async () => {
    const t = setup();
    await t.load();
    await t.play(0, 0);
    const b = t.backends[0]!;
    b.emit({ playing: false });
    t.session.handleMessage({
      type: "transport.pause",
      hostTimeMs: t.hostIn(0),
      positionMs: 1000,
    });
    await flush();
    const plays = b.callsOf("play").length;
    b.emit({ playing: true }); // late OS resume
    t.timers.advance(500);
    await flush();
    expect(b.callsOf("play")).toHaveLength(plays);
    expect(last(t)?.status).toBe("ready");
  });

  test("an audio service reset resyncs to the timeline", async () => {
    const t = setup();
    await t.load();
    await t.play(0, 0);
    const b = t.backends[0]!;
    const seeks = b.callsOf("seekToMs").length;
    b.emit({ mediaServicesDidReset: true });
    expect(b.callsOf("seekToMs").length).toBeGreaterThan(seeks); // immediately, not via the drift loop
  });

  test("leaving during an interruption: a later resume does nothing", async () => {
    const t = setup();
    await t.load();
    await t.play(0, 0);
    const b = t.backends[0]!;
    b.emit({ playing: false });
    t.session.dispose();
    const plays = b.callsOf("play").length;
    b.emit({ playing: true });
    t.timers.advance(1000);
    await flush();
    expect(b.callsOf("play")).toHaveLength(plays);
  });
});

describe("PlaybackSession: lock screen", () => {
  test("shows the room on the lock screen once playing, as a live stream", async () => {
    const t = setup();
    await t.load();
    expect(t.backends[0]!.lockScreen).toBeNull();
    await t.play(0, 0);
    expect(t.backends[0]!.lockScreen).toEqual({
      title: "Swarm Speaker",
      artist: "Room ABCD",
      isLiveStream: true,
    });
  });

  test("is set once per player, not on every resync", async () => {
    const t = setup();
    await t.load();
    await t.play(0, 0);
    t.session.resync();
    await flush();
    expect(t.backends[0]!.callsOf("setLockScreen").filter((c) => c.args[0] !== null)).toHaveLength(1);
  });

  test("is cleared when switching assets and when leaving", async () => {
    const t = setup();
    await t.load("a1");
    await t.load("a2");
    await t.play(0, 0, "a1");
    await t.play(0, 0, "a2");
    expect(t.backends[0]!.lockScreen).toBeNull();
    expect(t.backends[1]!.lockScreen).not.toBeNull();
    t.session.dispose();
    expect(t.backends[1]!.disposed).toBeGreaterThanOrEqual(1);
  });

  test("pressing pause on the lock screen mutes this node only: the room is untouched and play resyncs", async () => {
    const t = setup();
    await t.load();
    await t.play(0, 0);
    const b = t.backends[0]!;
    const sentBefore = t.sent.length;
    b.emit({ playing: false }); // lock-screen pause
    expect(t.sent).toHaveLength(sentBefore); // nothing is sent to the host
    expect(last(t)?.status).toBe("interrupted");
    t.timers.advance(5000);
    b.emit({ playing: true }); // lock-screen play
    t.timers.advance(100);
    await flush();
    expect(Number(b.callsOf("seekToMs").at(-1)?.args[0])).toBeGreaterThanOrEqual(5000);
    expect(last(t)?.status).toBe("playing");
  });
});

describe("PlaybackSession: audio service reset", () => {
  test("asks the app to reconfigure the audio session, then resyncs", async () => {
    const t = setup();
    await t.load();
    await t.play(0, 0);
    t.backends[0]!.emit({ mediaServicesDidReset: true });
    expect(t.audioResets()).toBe(1);
  });
});

describe("PlaybackSession: permanent audio focus loss (Android)", () => {
  test("stays interrupted with no auto-resume; Resume rejoins at the live position", async () => {
    const t = setup();
    await t.load();
    await t.play(0, 0);
    const b = t.backends[0]!;
    b.emit({ playing: false }); // another app took the audio for good
    t.timers.advance(30_000);
    expect(last(t)?.status).toBe("interrupted");
    expect(b.callsOf("play")).toHaveLength(1);

    t.session.resync(); // the Resume button
    await flush();
    expect(b.callsOf("play")).toHaveLength(2);
    expect(Number(b.callsOf("seekToMs").at(-1)?.args[0])).toBeGreaterThanOrEqual(30_000);
    expect(last(t)?.status).toBe("playing");
  });
});
