import type { NowPlaying } from "../../modules/swarm-audio";
import type { NowPlayingApi, NowPlayingControl } from "./NowPlayingTracker";

const BASE = "https://api.spotify.com/v1/me/player";

export interface SpotifyTokens {
  /** A usable access token, or null when the user has not connected Spotify. */
  get(): Promise<string | null>;
  /** Force a refresh (after a 401); null when it cannot be refreshed. */
  refresh(): Promise<string | null>;
}

interface Image {
  url?: string;
  width?: number | null;
}

/** Closest image to 300 px that is https (the desktop cap is 300 KB; Spotify's own CDN is small). */
function pickImage(images: Image[] | undefined): string | null {
  const ok = (images ?? []).filter((i) => typeof i.url === "string" && i.url.startsWith("https://"));
  if (ok.length === 0) return null;
  const dist = (i: Image) => Math.abs((i.width ?? 300) - 300);
  return ok.sort((a, b) => dist(a) - dist(b))[0]!.url!;
}

/* eslint-disable @typescript-eslint/no-explicit-any */
function toNowPlaying(body: any): NowPlaying | null {
  const item = body?.item;
  if (!item) return null; // ads and unknown content have no item
  const episode = body.currently_playing_type === "episode";
  if (!episode && body.currently_playing_type !== "track") return null;
  return {
    title: String(item.name ?? ""),
    artist: episode ? String(item.show?.name ?? "") : (item.artists ?? []).map((a: any) => a.name).join(", "),
    album: episode ? "" : String(item.album?.name ?? ""),
    artwork: pickImage(episode ? (item.images ?? item.show?.images) : item.album?.images),
    playing: body.is_playing === true,
    sourceApp: "Spotify",
  };
}

interface Response {
  ok: boolean;
  status: number;
  headers: { get(name: string): string | null };
  json(): Promise<unknown>;
}
type FetchFn = (url: string, init?: { method?: string; headers?: Record<string, string> }) => Promise<Response>;

/**
 * Spotify through its Web API: works for any signed-in Spotify account playing anywhere, with no
 * SDK binary. Control needs Premium (a free account gets `false`). Never throws: a poll that
 * fails just shows nothing until the next one.
 */
export function createSpotifyApi(o: { fetch: FetchFn; tokens: SpotifyTokens; now?: () => number }): NowPlayingApi {
  const now = o.now ?? Date.now;
  let blockedUntil = 0;
  let lastPlaying = false;

  async function call(method: string, path: string): Promise<Response | null> {
    if (now() < blockedUntil) return null;
    let token = await o.tokens.get();
    if (!token) return null;
    try {
      let res = await o.fetch(`${BASE}${path}`, { method, headers: { Authorization: `Bearer ${token}` } });
      if (res.status === 401) {
        token = await o.tokens.refresh();
        if (!token) return null;
        res = await o.fetch(`${BASE}${path}`, { method, headers: { Authorization: `Bearer ${token}` } });
      }
      if (res.status === 429) {
        const secs = Number(res.headers.get("retry-after"));
        blockedUntil = now() + (Number.isFinite(secs) && secs > 0 ? secs : 5) * 1000;
        return null;
      }
      return res;
    } catch {
      return null;
    }
  }

  return {
    async current() {
      const res = await call("GET", "/currently-playing?additional_types=episode");
      if (!res || res.status !== 200) return null;
      try {
        const np = toNowPlaying(await res.json());
        lastPlaying = np?.playing ?? false;
        return np;
      } catch {
        return null;
      }
    },
    async control(c: NowPlayingControl) {
      const [method, path] =
        c === "next" ? ["POST", "/next"] : c === "previous" ? ["POST", "/previous"] : ["PUT", lastPlaying ? "/pause" : "/play"];
      const res = await call(method!, path!);
      return !!res && res.ok;
    },
  };
}
