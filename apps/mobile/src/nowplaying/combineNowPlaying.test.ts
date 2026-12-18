/// <reference types="bun" />
import { describe, expect, test } from "bun:test";

import type { NowPlaying } from "../../modules/swarm-audio";
import { combineNowPlaying } from "./combineNowPlaying";
import type { NowPlayingApi } from "./NowPlayingTracker";

const np = (title: string, playing: boolean, app: string): NowPlaying => ({ title, artist: "x", album: "", artwork: null, playing, sourceApp: app });

function src(current: NowPlaying | null | "throw") {
  const calls: string[] = [];
  const api: NowPlayingApi = {
    current: async () => {
      if (current === "throw") throw new Error("boom");
      return current;
    },
    control: async (c) => (calls.push(c), true),
  };
  return { api, calls };
}

describe("combineNowPlaying", () => {
  test("a playing source beats a paused one, whatever the order", async () => {
    const a = src(np("paused", false, "Apple Music"));
    const b = src(np("live", true, "Spotify"));
    expect((await combineNowPlaying([a.api, b.api]).current())?.title).toBe("live");
  });

  test("with both paused or both playing, the first source wins", async () => {
    expect((await combineNowPlaying([src(np("1", true, "A")).api, src(np("2", true, "B")).api]).current())?.title).toBe("1");
    expect((await combineNowPlaying([src(np("1", false, "A")).api, src(np("2", false, "B")).api]).current())?.title).toBe("1");
  });

  test("a failing or empty source is ignored", async () => {
    const out = combineNowPlaying([src("throw").api, src(null).api, src(np("ok", true, "B")).api]);
    expect((await out.current())?.title).toBe("ok");
    expect(await combineNowPlaying([src(null).api]).current()).toBeNull();
  });

  test("controls go to the source that supplied the track on screen", async () => {
    const a = src(np("a", false, "A"));
    const b = src(np("b", true, "B"));
    const out = combineNowPlaying([a.api, b.api]);
    await out.current();
    await out.control("next");
    expect(b.calls).toEqual(["next"]);
    expect(a.calls).toEqual([]);
  });

  test("with nothing on screen, controls return false", async () => {
    expect(await combineNowPlaying([src(null).api]).control("next")).toBe(false);
  });
});
