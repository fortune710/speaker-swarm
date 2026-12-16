import type { NowPlaying } from "../../modules/swarm-audio";

/** Same cap as the desktop: a cover sent to the UI is at most this many decoded bytes. */
export const MAX_ARTWORK_BYTES = 300_000;

const DATA_URL = /^data:image\/(?:png|jpeg);base64,([A-Za-z0-9+/]*={0,2})$/;

/** Only `https:` URLs and small PNG/JPEG data URLs are safe to show; anything else is dropped. */
export function sanitizeArtwork(value: string | null | undefined): string | null {
  if (!value) return null;
  if (value.startsWith("https://")) {
    try {
      return new URL(value).protocol === "https:" ? value : null;
    } catch {
      return null;
    }
  }
  const m = DATA_URL.exec(value);
  if (!m) return null;
  const b64 = m[1]!;
  const pad = b64.endsWith("==") ? 2 : b64.endsWith("=") ? 1 : 0;
  const bytes = Math.floor((b64.length * 3) / 4) - pad;
  return bytes <= MAX_ARTWORK_BYTES ? value : null;
}

const text = (v: unknown): string => (typeof v === "string" ? v.trim() : "");

/** Cleans what the native layer reports; null when nothing identifiable is playing. */
export function normalizeNowPlaying(raw: NowPlaying | null | undefined): NowPlaying | null {
  if (!raw || typeof raw !== "object") return null;
  const title = text(raw.title);
  const artist = text(raw.artist);
  if (!title && !artist) return null;
  return {
    title,
    artist,
    album: text(raw.album),
    artwork: sanitizeArtwork(raw.artwork),
    playing: raw.playing === true,
    sourceApp: text(raw.sourceApp) || null,
  };
}
