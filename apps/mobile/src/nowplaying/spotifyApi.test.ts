/// <reference types="bun" />
import { describe, expect, test } from "bun:test";

import { createSpotifyApi, type SpotifyTokens } from "./spotifyApi";

interface Call {
  url: string;
  method: string;
  auth: string | null;
}

function setup(responses: Array<{ status: number; body?: unknown; headers?: Record<string, string> }>, tokens?: Partial<SpotifyTokens>) {
  const calls: Call[] = [];
  let i = 0;
  let nowMs = 1_000_000;
  const fetchFn = async (url: string, init?: { method?: string; headers?: Record<string, string> }) => {
    calls.push({ url, method: init?.method ?? "GET", auth: init?.headers?.Authorization ?? null });
    const r = responses[Math.min(i++, responses.length - 1)]!;
    return {
      ok: r.status >= 200 && r.status < 300,
      status: r.status,
      headers: { get: (k: string) => r.headers?.[k.toLowerCase()] ?? null },
      json: async () => r.body,
    };
  };
  const tk: SpotifyTokens = {
    get: async () => "tok1",
    refresh: async () => "tok2",
    ...tokens,
  };
  const api = createSpotifyApi({ fetch: fetchFn as never, tokens: tk, now: () => nowMs });
  return { api, calls, advance: (ms: number) => (nowMs += ms) };
}

const track = {
  is_playing: true,
  currently_playing_type: "track",
  item: {
    name: "Song",
    artists: [{ name: "A" }, { name: "B" }],
    album: {
      name: "Album",
      images: [
        { url: "https://i.scdn.co/big", width: 640 },
        { url: "https://i.scdn.co/mid", width: 300 },
        { url: "https://i.scdn.co/small", width: 64 },
      ],
    },
  },
};

describe("spotify current()", () => {
  test("maps a track and uses the bearer token", async () => {
    const { api, calls } = setup([{ status: 200, body: track }]);
    expect(await api.current()).toEqual({
      title: "Song",
      artist: "A, B",
      album: "Album",
      artwork: "https://i.scdn.co/mid",
      playing: true,
      sourceApp: "Spotify",
    });
    expect(calls[0]!.url).toBe("https://api.spotify.com/v1/me/player/currently-playing?additional_types=episode");
    expect(calls[0]!.auth).toBe("Bearer tok1");
  });

  test("nothing playing (204) is null", async () => {
    expect(await setup([{ status: 204 }]).api.current()).toBeNull();
  });

  test("a paused track is still reported, as paused", async () => {
    const { api } = setup([{ status: 200, body: { ...track, is_playing: false } }]);
    expect((await api.current())?.playing).toBe(false);
  });

  test("a podcast episode uses the show as the artist", async () => {
    const { api } = setup([
      { status: 200, body: { is_playing: true, currently_playing_type: "episode", item: { name: "Ep", show: { name: "Show", images: [{ url: "https://i.scdn.co/s", width: 300 }] } } } },
    ]);
    expect(await api.current()).toMatchObject({ title: "Ep", artist: "Show", artwork: "https://i.scdn.co/s" });
  });

  test("ads and unknown items are null", async () => {
    expect(await setup([{ status: 200, body: { is_playing: true, currently_playing_type: "ad", item: null } }]).api.current()).toBeNull();
  });

  test("a non-https image is dropped", async () => {
    const t = structuredClone(track);
    t.item.album.images = [{ url: "http://insecure/x", width: 300 }];
    expect((await setup([{ status: 200, body: t }]).api.current())?.artwork).toBeNull();
  });

  test("401 refreshes the token once and retries", async () => {
    const { api, calls } = setup([{ status: 401 }, { status: 200, body: track }]);
    expect((await api.current())?.title).toBe("Song");
    expect(calls.map((c) => c.auth)).toEqual(["Bearer tok1", "Bearer tok2"]);
  });

  test("when refresh fails, it is null and does not loop", async () => {
    const { api, calls } = setup([{ status: 401 }], { refresh: async () => null });
    expect(await api.current()).toBeNull();
    expect(calls).toHaveLength(1);
  });

  test("no token (not connected) makes no request", async () => {
    const { api, calls } = setup([{ status: 200, body: track }], { get: async () => null });
    expect(await api.current()).toBeNull();
    expect(calls).toHaveLength(0);
  });

  test("429 honours Retry-After before asking again", async () => {
    const { api, calls, advance } = setup([{ status: 429, headers: { "retry-after": "5" } }, { status: 200, body: track }]);
    expect(await api.current()).toBeNull();
    advance(2000);
    expect(await api.current()).toBeNull();
    expect(calls).toHaveLength(1);
    advance(4000);
    expect((await api.current())?.title).toBe("Song");
  });

  test("network errors are null, not thrown", async () => {
    const api = createSpotifyApi({ fetch: (async () => { throw new Error("offline"); }) as never, tokens: { get: async () => "t", refresh: async () => null } });
    expect(await api.current()).toBeNull();
  });
});

describe("spotify control()", () => {
  test("playPause pauses while playing and plays while paused", async () => {
    const s = setup([{ status: 200, body: track }, { status: 204 }, { status: 200, body: { ...track, is_playing: false } }, { status: 204 }]);
    await s.api.current();
    expect(await s.api.control("playPause")).toBe(true);
    expect(s.calls[1]).toMatchObject({ method: "PUT", url: "https://api.spotify.com/v1/me/player/pause" });
    await s.api.current();
    await s.api.control("playPause");
    expect(s.calls[3]).toMatchObject({ method: "PUT", url: "https://api.spotify.com/v1/me/player/play" });
  });

  test("next and previous are POSTs", async () => {
    const s = setup([{ status: 204 }]);
    await s.api.control("next");
    await s.api.control("previous");
    expect(s.calls.map((c) => [c.method, c.url])).toEqual([
      ["POST", "https://api.spotify.com/v1/me/player/next"],
      ["POST", "https://api.spotify.com/v1/me/player/previous"],
    ]);
  });

  test("a non-Premium account (403) is false, not an error", async () => {
    expect(await setup([{ status: 403 }]).api.control("next")).toBe(false);
  });
});
