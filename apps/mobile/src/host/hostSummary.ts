import type { CalibUiState } from "@/calibration/MobileCalibrationSession";
import type { NowPlaying } from "../../modules/swarm-audio";
import type { HostState } from "./HostSession";

export type PillTone = "neutral" | "warn" | "ok";

export function speakersPill(count: number): string {
  return `${count} speaker${count === 1 ? "" : "s"} live`;
}

/** Same wording as the web room header. */
export function syncPill(skewMs: number | null): string {
  return skewMs === null ? "Sync 0 ms" : `Sync ±${Math.abs(skewMs).toFixed(1)} ms`;
}

export function calibrationPill(c: CalibUiState): { label: string; tone: PillTone } {
  return c.active ? { label: "Calibrating…", tone: "warn" } : { label: "Not calibrated", tone: "neutral" };
}

export interface TransportSummary {
  title: string;
  subtitle: string;
  playing: boolean;
  /** A file pauses here; system audio passes the press to the phone's player when it reports a track. */
  canPlayPause: boolean;
  /** A file restarts; system audio asks the phone's player for the previous track. */
  canPrev: boolean;
  /** Only the phone's player has a next track; a single file has none. */
  canNext: boolean;
}

/** m:ss, like the web progress bar. */
export function formatClock(ms: number): string {
  const total = Number.isFinite(ms) ? Math.max(0, Math.floor(ms / 1000)) : 0;
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, "0")}`;
}

/** What the bottom transport bar shows for the host's current source. */
export function transportSummary(hs: HostState, nowPlaying: NowPlaying | null): TransportSummary {
  if (hs.source === "file") {
    return { title: hs.fileName ?? "Audio file", subtitle: "Local file", playing: hs.playing, canPlayPause: true, canPrev: true, canNext: false };
  }
  if (hs.source === "system-audio") {
    if (nowPlaying?.title) {
      const subtitle = [nowPlaying.artist, nowPlaying.sourceApp].filter(Boolean).join(" · ");
      return { title: nowPlaying.title, subtitle, playing: nowPlaying.playing, canPlayPause: true, canPrev: true, canNext: true };
    }
    return { title: "Phone audio", subtitle: "Sharing this device's audio", playing: true, canPlayPause: false, canPrev: false, canNext: false };
  }
  return { title: "Nothing playing", subtitle: "Pick a source", playing: false, canPlayPause: false, canPrev: false, canNext: false };
}
