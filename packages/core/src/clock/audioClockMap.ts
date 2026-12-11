/**
 * Maps host timeline milliseconds to AudioContext.currentTime seconds.
 *
 * Uses getOutputTimestamp() when available to account for output latency:
 *   contextTime ≈ performance.now()/1000 - (performanceTime/1000 - contextTime)
 *
 * Pure math over injected readings — no DOM imports.
 */
export interface AudioTimestampReading {
  /** AudioContext.currentTime (seconds) */
  contextTime: number;
  /** performance.now() aligned with the reading (ms) */
  performanceTime: number;
  /** Optional AudioContext.outputLatency + baseLatency (seconds) */
  outputLatencySec?: number;
  baseLatencySec?: number;
}

export interface AudioClockMapState {
  /** host_ms ≈ local_perf_ms + offsetMs */
  hostOffsetMs: number;
}

export function hostMsToContextTime(
  hostMs: number,
  reading: AudioTimestampReading,
  state: AudioClockMapState,
): number {
  const localPerfMs = hostMs - state.hostOffsetMs;
  const deltaPerfSec = (localPerfMs - reading.performanceTime) / 1000;
  const latency =
    (reading.outputLatencySec ?? 0) + (reading.baseLatencySec ?? 0);
  return reading.contextTime + deltaPerfSec - latency;
}

export function contextTimeToHostMs(
  contextTime: number,
  reading: AudioTimestampReading,
  state: AudioClockMapState,
): number {
  const deltaSec = contextTime - reading.contextTime;
  const localPerfMs = reading.performanceTime + deltaSec * 1000;
  return localPerfMs + state.hostOffsetMs;
}
