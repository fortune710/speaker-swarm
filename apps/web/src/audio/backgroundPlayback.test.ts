import { describe, expect, test } from "bun:test";
import {
  installContextResumer,
  setupMediaSession,
  silentWavDataUrl,
  startKeepAlive,
  type AudioElementLike,
  type CtxLike,
  type DocLike,
  type MediaSessionLike,
} from "./backgroundPlayback";

describe("silentWavDataUrl", () => {
  test("is a WAV data URL whose samples are all silence", () => {
    const url = silentWavDataUrl();
    expect(url.startsWith("data:audio/wav;base64,")).toBe(true);
    const bytes = Buffer.from(url.split(",")[1] ?? "", "base64");
    expect(bytes.subarray(0, 4).toString()).toBe("RIFF");
    expect(bytes.subarray(8, 12).toString()).toBe("WAVE");
    const samples = bytes.subarray(44);
    expect(samples.length).toBeGreaterThan(0);
    expect(samples.every((b) => b === 0x80)).toBe(true); // 8-bit unsigned silence
  });
});

function fakeAudio(playResult: () => Promise<void> = () => Promise.resolve()) {
  const log: string[] = [];
  const el: AudioElementLike = {
    src: "",
    loop: false,
    play: () => {
      log.push("play");
      return playResult();
    },
    pause: () => void log.push("pause"),
    removeAttribute: (n) => void log.push(`remove:${n}`),
  };
  return { el, log };
}

describe("startKeepAlive", () => {
  test("plays a silent looping track and stops it cleanly", () => {
    const { el, log } = fakeAudio();
    const h = startKeepAlive(() => el);
    expect(el.loop).toBe(true);
    expect(el.src).toBe(silentWavDataUrl());
    expect(log).toEqual(["play"]);
    h.stop();
    expect(log).toEqual(["play", "pause", "remove:src"]);
  });

  test("a blocked play() never throws", async () => {
    const { el } = fakeAudio(() => Promise.reject(new Error("NotAllowedError")));
    expect(() => startKeepAlive(() => el)).not.toThrow();
    await Promise.resolve();
  });
});

describe("setupMediaSession", () => {
  function fakeSession() {
    const handlers = new Map<string, (() => void) | null>();
    const ms: MediaSessionLike = {
      metadata: null,
      setActionHandler: (a, h) => void handlers.set(a, h),
    };
    return { ms, handlers };
  }
  const make = (i: { title: string; artist: string }) => ({ ...i, made: true });

  test("shows the room as a player and wires play and pause", () => {
    const { ms, handlers } = fakeSession();
    const calls: string[] = [];
    setupMediaSession(ms, make, { title: "Swarm", artist: "Room ABCD" }, {
      onPlay: () => calls.push("play"),
      onPause: () => calls.push("pause"),
    });
    expect(ms.metadata).toEqual({ title: "Swarm", artist: "Room ABCD", made: true });
    handlers.get("play")?.();
    handlers.get("pause")?.();
    expect(calls).toEqual(["play", "pause"]);
  });

  test("the cleanup removes the handlers", () => {
    const { ms, handlers } = fakeSession();
    const off = setupMediaSession(ms, make, { title: "t", artist: "a" }, { onPlay: () => undefined, onPause: () => undefined });
    off();
    expect(handlers.get("play")).toBeNull();
    expect(handlers.get("pause")).toBeNull();
  });

  test("a browser without Media Session is fine", () => {
    expect(() => setupMediaSession(undefined, make, { title: "t", artist: "a" }, { onPlay: () => undefined, onPause: () => undefined })()).not.toThrow();
  });
});

describe("installContextResumer", () => {
  function setup(state: string, resume: () => Promise<void> = () => Promise.resolve()) {
    let ctxCb: (() => void) | null = null;
    let docCb: (() => void) | null = null;
    const resumed: string[] = [];
    const ctx: CtxLike & { state: string } = {
      state,
      resume: () => {
        resumed.push("resume");
        return resume();
      },
      addEventListener: (_t, cb) => void (ctxCb = cb),
      removeEventListener: () => void (ctxCb = null),
    };
    const doc: DocLike & { visibilityState: string } = {
      visibilityState: "visible",
      addEventListener: (_t, cb) => void (docCb = cb),
      removeEventListener: () => void (docCb = null),
    };
    const blocked: boolean[] = [];
    const off = installContextResumer(ctx, doc, (b) => blocked.push(b));
    return { ctx, doc, resumed, blocked, off, fireCtx: () => ctxCb?.(), fireDoc: () => docCb?.(), listeners: () => [ctxCb, docCb] };
  }
  const tick = () => new Promise((r) => setTimeout(r, 0));

  test("resumes a suspended context when the tab comes back", async () => {
    const s = setup("suspended", () => {
      s.ctx.state = "running";
      return Promise.resolve();
    });
    s.fireDoc();
    await tick();
    expect(s.resumed).toEqual(["resume"]);
    expect(s.blocked.at(-1)).toBe(false);
  });

  test("does nothing while the context is running", async () => {
    const s = setup("running");
    s.fireDoc();
    await tick();
    expect(s.resumed).toEqual([]);
  });

  test("resumes when the system interrupts the context", async () => {
    const s = setup("running");
    s.ctx.state = "interrupted";
    s.fireCtx();
    await tick();
    expect(s.resumed).toEqual(["resume"]);
  });

  test("reports blocked when the browser refuses to resume, so the page can ask for a tap", async () => {
    const s = setup("suspended", () => Promise.resolve()); // resume resolves but state stays suspended
    s.fireDoc();
    await tick();
    expect(s.blocked.at(-1)).toBe(true);
  });

  test("a hidden tab is left alone, and the cleanup removes both listeners", async () => {
    const s = setup("suspended");
    s.doc.visibilityState = "hidden";
    s.fireDoc();
    await tick();
    expect(s.resumed).toEqual([]);
    s.off();
    expect(s.listeners()).toEqual([null, null]);
  });
});
