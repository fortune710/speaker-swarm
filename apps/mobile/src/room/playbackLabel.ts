import type { PlaybackState } from "@/playback/PlaybackSession";

/** Beyond this drift the node is audibly out of step and shown as catching up. */
const CATCHING_UP_MS = 15;

function signed(ms: number): string {
  return `${ms >= 0 ? "+" : ""}${ms.toFixed(1)} ms`;
}

/** One-line, human-readable playback status for the Room screen. */
export function describePlayback(state: PlaybackState): string {
  switch (state.status) {
    case "idle":
      return "Waiting for the host to start audio";
    case "loading":
      return "Getting the audio ready…";
    case "ready":
      return "Ready · waiting for the host to press play";
    case "playing":
      if (state.skewMs === null) return "Playing · syncing…";
      return Math.abs(state.skewMs) > CATCHING_UP_MS
        ? `Playing · catching up (${signed(state.skewMs)})`
        : `Playing · in sync (${signed(state.skewMs)})`;
    case "interrupted":
      return "Paused by the system (a call or another app) · will resume";
    case "error":
      return state.error ? `Audio problem: ${state.error}` : "Audio problem";
  }
}
