import type { ArtworkVariant } from "@/components/ui/Artwork";

export type RepeatMode = "off" | "all" | "one";

export interface TrackEntry {
  id: string;
  kind: "demo" | "upload";
  title: string;
  subtitle: string;
  artwork: ArtworkVariant;
  durationMs: number;
  /** Demo tracks are regenerated and uploaded on every play. */
  demoId?: "flying_bee" | "rolling_thunder" | "ping_pong";
  /** Uploaded tracks keep their server asset, so replaying them is free. */
  assetId?: string;
}

export interface PlaylistState {
  ids: string[];
  currentId: string | null;
  /** Ids played before the current one, oldest first. */
  history: string[];
  shuffle: boolean;
  repeat: RepeatMode;
}

/** Index of the current track, or -1. */
function indexOf(s: PlaylistState): number {
  return s.currentId === null ? -1 : s.ids.indexOf(s.currentId);
}

/**
 * The id that follows the current one, or null when there is nowhere to go.
 * `rand` is injectable (0 <= rand < 1) so shuffle is testable.
 */
export function pickNext(s: PlaylistState, rand: () => number = Math.random): string | null {
  const n = s.ids.length;
  if (n === 0) return null;
  const i = indexOf(s);
  if (s.shuffle) {
    if (n === 1) return s.repeat === "off" ? null : s.ids[0] ?? null;
    const others = s.ids.filter((id) => id !== s.currentId);
    return others[Math.floor(rand() * others.length)] ?? null;
  }
  if (i === -1) return s.ids[0] ?? null;
  if (i + 1 < n) return s.ids[i + 1] ?? null;
  return s.repeat === "off" ? null : (s.ids[0] ?? null);
}

/** What plays when the current track finishes by itself. */
export function pickAfterEnd(s: PlaylistState, rand: () => number = Math.random): string | null {
  if (s.repeat === "one" && s.currentId !== null) return s.currentId;
  return pickNext(s, rand);
}

/** The id for the Previous button, or null. Restarting is the caller's job. */
export function pickPrev(s: PlaylistState): string | null {
  const last = s.history[s.history.length - 1];
  if (last !== undefined && s.ids.includes(last)) return last;
  const n = s.ids.length;
  const i = indexOf(s);
  if (n === 0 || i === -1) return null;
  if (i > 0) return s.ids[i - 1] ?? null;
  return s.repeat === "off" ? null : (s.ids[n - 1] ?? null);
}

/** Repeat starts off: playback stops after the last track. */
export const DEFAULT_REPEAT: RepeatMode = "off";

/** Past this point Previous restarts the track instead of leaving it. */
export const PREV_RESTART_MS = 3000;

export function canGoNext(s: PlaylistState): boolean {
  return s.currentId !== null && pickNext(s, () => 0) !== null;
}

/** Shuffling needs somewhere else to go: a lone track has nothing to shuffle. */
export function canShuffle(s: PlaylistState): boolean {
  return s.ids.length > 1;
}

export type PrevAction = { kind: "restart" } | { kind: "track"; id: string };

/** What Previous does: restart the track, or move to another (or, with repeat, the same) one. */
export function resolvePrev(s: PlaylistState, positionMs: number): PrevAction {
  if (positionMs > PREV_RESTART_MS) return { kind: "restart" };
  const id = pickPrev(s);
  return id === null ? { kind: "restart" } : { kind: "track", id };
}

export interface TransportAvailability {
  shuffle: boolean;
  prev: boolean;
  next: boolean;
  repeat: boolean;
}

/** Which transport buttons are usable. Non-hosts can't drive playback at all. */
export function transportAvailability(s: PlaylistState, isHost: boolean): TransportAvailability {
  const hasTrack = s.currentId !== null;
  return {
    shuffle: isHost && canShuffle(s),
    prev: isHost && hasTrack,
    next: isHost && canGoNext(s),
    repeat: isHost,
  };
}

export function nextRepeat(mode: RepeatMode): RepeatMode {
  return mode === "off" ? "all" : mode === "all" ? "one" : "off";
}

/** Moves forward to `id`, recording the track we leave in the history. */
export function advanceTo(s: PlaylistState, id: string): PlaylistState {
  const history =
    s.currentId !== null && s.currentId !== id ? [...s.history, s.currentId].slice(-50) : s.history;
  return { ...s, currentId: id, history };
}

/** Moves back to `id`, dropping it from the history. */
export function backTo(s: PlaylistState, id: string): PlaylistState {
  const at = s.history.lastIndexOf(id);
  return { ...s, currentId: id, history: at === -1 ? s.history : s.history.slice(0, at) };
}
