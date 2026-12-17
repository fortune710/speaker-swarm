/// <reference types="bun" />
import { describe, expect, test } from "bun:test";

import type { NowPlaying } from "../../modules/swarm-audio";
import { FakeTimers } from "../playback/FakeTimers";
import { MAX_ARTWORK_BYTES, normalizeNowPlaying, sanitizeArtwork } from "./artwork";
import { NowPlayingTracker } from "./NowPlayingTracker";

const PNG = "data:image/png;base64,iVBORw0KGgo=";
const JPG = "data:image/jpeg;base64,/9j/4AAQ";

describe("sanitizeArtwork (same rules as the desktop)", () => {
  test("https URLs and small PNG/JPEG data URLs pass", () => {
    expect(sanitizeArtwork("https://cdn.example.com/a.jpg")).toBe("https://cdn.example.com/a.jpg");
    expect(sanitizeArtwork(PNG)).toBe(PNG);
    expect(sanitizeArtwork(JPG)).toBe(JPG);
  });

  test("http, file, javascript, SVG and unknown data are refused", () => {
    for (const bad of [
      "http://cdn.example.com/a.jpg",
      "file:///etc/passwd",
      "javascript:alert(1)",
      "data:image/svg+xml;base64,PHN2Zz4=",
      "data:text/html;base64,PGI+",
      "ftp://x/a.png",
      "",
    ]) {
      expect(sanitizeArtwork(bad)).toBeNull();
    }
    expect(sanitizeArtwork(null)).toBeNull();
  });

  test("a data URL over the size cap is refused", () => {
    const big = `data:image/png;base64,${"A".repeat(Math.ceil((MAX_ARTWORK_BYTES * 4) / 3) + 8)}`;
    expect(sanitizeArtwork(big)).toBeNull();
    expect(MAX_ARTWORK_BYTES).toBe(300_000);
  });
});

describe("normalizeNowPlaying", () => {
  test("trims text and sanitizes artwork", () => {
    expect(
      normalizeNowPlaying({ title: "  Song ", artist: " A ", album: "B", artwork: "http://x/a.png", playing: true, sourceApp: "Spotify" }),
    ).toEqual({ title: "Song", artist: "A", album: "B", artwork: null, playing: true, sourceApp: "Spotify" });
  });

  test("nothing identifiable means nothing is playing", () => {
    expect(normalizeNowPlaying(null)).toBeNull();
    expect(normalizeNowPlaying({ title: " ", artist: "", album: "", artwork: null, playing: true, sourceApp: null })).toBeNull();
    expect(normalizeNowPlaying("junk" as never)).toBeNull();
  });

  test("a paused track is kept (shown paused)", () => {
    expect(normalizeNowPlaying({ title: "T", artist: "", album: "", artwork: null, playing: false, sourceApp: null })?.playing).toBe(false);
  });
});

const track = (title: string, playing = true): NowPlaying => ({
  title,
  artist: "A",
  album: "B",
  artwork: null,
  playing,
  sourceApp: "Music",
});

function setup(initial: (NowPlaying | null)[]) {
  const timers = new FakeTimers();
  const queue = [...initial];
  let last: NowPlaying | null = null;
  const controls: string[] = [];
  const changes: (NowPlaying | null)[] = [];
  const api = {
    current: async () => {
      if (queue.length) last = queue.shift()!;
      return last;
    },
    control: async (c: string) => {
      controls.push(c);
      return true;
    },
  };
  const tracker = new NowPlayingTracker({ api, timers, onChange: (n) => changes.push(n) });
  return { tracker, timers, controls, changes, queue };
}

const tick = async (t: FakeTimers, ms: number) => {
  t.advance(ms);
  for (let i = 0; i < 10; i++) await Promise.resolve();
};

describe("NowPlayingTracker", () => {
  test("is silent until the host is on system audio", async () => {
    const t = setup([track("A")]);
    await tick(t.timers, 10_000);
    expect(t.changes).toEqual([]);
    expect(t.timers.pendingCount()).toBe(0);
  });

  test("reports the current track at once, then only real changes every 2 s", async () => {
    const t = setup([track("A"), track("A"), track("A"), track("B")]);
    t.tracker.setActive(true);
    await tick(t.timers, 0);
    expect(t.changes.map((c) => c?.title)).toEqual(["A"]);
    await tick(t.timers, 2000);
    await tick(t.timers, 2000);
    expect(t.changes.map((c) => c?.title)).toEqual(["A"]);
    await tick(t.timers, 2000);
    expect(t.changes.map((c) => c?.title)).toEqual(["A", "B"]);
  });

  test("a pause counts as a change; everything stopping reports null", async () => {
    const t = setup([track("A"), track("A", false), null]);
    t.tracker.setActive(true);
    await tick(t.timers, 0);
    await tick(t.timers, 2000);
    await tick(t.timers, 2000);
    expect(t.changes.map((c) => c && c.playing)).toEqual([true, false, null]);
  });

  test("leaving system audio stops polling and clears the footer", async () => {
    const t = setup([track("A")]);
    t.tracker.setActive(true);
    await tick(t.timers, 0);
    t.tracker.setActive(false);
    expect(t.timers.pendingCount()).toBe(0);
    expect(t.changes.at(-1)).toBeNull();
  });

  test("a control press goes to the player and the new state shows at once", async () => {
    const t = setup([track("A"), track("A", false)]);
    t.tracker.setActive(true);
    await tick(t.timers, 0);
    await expect(t.tracker.control("playPause")).resolves.toBe(true);
    expect(t.controls).toEqual(["playPause"]);
    expect(t.changes.at(-1)?.playing).toBe(false);
  });

  test("a failing player API keeps the last track and does not throw", async () => {
    const timers = new FakeTimers();
    const changes: (NowPlaying | null)[] = [];
    let fail = false;
    const tracker = new NowPlayingTracker({
      api: {
        current: async () => {
          if (fail) throw new Error("service gone");
          return track("A");
        },
        control: async () => false,
      },
      timers,
      onChange: (n) => changes.push(n),
    });
    tracker.setActive(true);
    await tick(timers, 0);
    fail = true;
    await tick(timers, 2000);
    expect(changes.map((c) => c?.title)).toEqual(["A"]);
  });

  test("latest() gives the initial value for a screen that opens later", async () => {
    const t = setup([track("A")]);
    t.tracker.setActive(true);
    await tick(t.timers, 0);
    expect(t.tracker.latest()?.title).toBe("A");
  });
});
