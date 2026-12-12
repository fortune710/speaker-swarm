import { effectiveOutputOffsetMs } from "@swarm/core";
import type { PlaybackEngine } from "./PlaybackEngine";

/** Apply measured output latency + ±50 ms trim to the local scheduler. */
export function applyNodeLatency(
  playback: PlaybackEngine,
  state: { measuredOutputLatencyMs: number; delayTrimMs: number } | undefined,
): void {
  if (!state) {
    playback.setOutputOffset(0);
    return;
  }
  playback.setOutputOffset(effectiveOutputOffsetMs(state));
}
