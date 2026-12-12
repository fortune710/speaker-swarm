/**
 * Output latency / Bluetooth bridge calibration helpers (DEF-202).
 *
 * Each node emits a chirp and detects its own arrival via mic to compute
 * true end-to-end acoustic delay (including Bluetooth A2DP). The measured
 * offset is stored per node and applied by the playback scheduler.
 */

/** Residual skew ceiling after compensation (ms). */
export const SKEW_CEILING_MS = 25;

/** Manual fine-tune trim range (ms). */
export const DELAY_TRIM_MIN_MS = -50;
export const DELAY_TRIM_MAX_MS = 50;
export const DELAY_TRIM_STEP_MS = 1;

export interface LatencySample {
  /** Local emit host time (ms). */
  emitHostMs: number;
  /** Detected self-loopback arrival host time (ms). */
  detectHostMs: number;
  confidence: number;
}

export interface NodeLatencyState {
  nodeId: string;
  /** Measured end-to-end output latency (ms). */
  measuredOutputLatencyMs: number;
  /** Manual ±50 ms trim on top of measured offset. */
  delayTrimMs: number;
  /** Host time when measurement was taken; stale if re-calib invalidates. */
  calibratedAtHostMs: number;
  /** Calibration session id that produced this measurement. */
  sessionId: string;
  /** True when residual skew vs room median exceeds {@link SKEW_CEILING_MS}. */
  skewWarning: boolean;
}

/** Effective scheduler offset = measured + clamped trim. */
export function effectiveOutputOffsetMs(state: Pick<NodeLatencyState, "measuredOutputLatencyMs" | "delayTrimMs">): number {
  return state.measuredOutputLatencyMs + clampTrim(state.delayTrimMs);
}

export function clampTrim(ms: number): number {
  const stepped = Math.round(ms / DELAY_TRIM_STEP_MS) * DELAY_TRIM_STEP_MS;
  return Math.max(DELAY_TRIM_MIN_MS, Math.min(DELAY_TRIM_MAX_MS, stepped));
}

/**
 * Estimate output latency from self-loopback samples.
 * Returns median of high-confidence detections.
 */
export function estimateOutputLatencyMs(samples: LatencySample[]): number {
  const good = samples
    .filter((s) => s.confidence >= 0.35)
    .map((s) => s.detectHostMs - s.emitHostMs)
    .filter((d) => Number.isFinite(d) && d >= 0 && d < 1000);
  if (good.length === 0) return 0;
  good.sort((a, b) => a - b);
  const mid = Math.floor(good.length / 2);
  return good.length % 2 === 0 ? (good[mid - 1]! + good[mid]!) / 2 : good[mid]!;
}

/** Flag nodes whose measured latency is > ceiling above room median. */
export function applySkewWarnings(states: NodeLatencyState[]): NodeLatencyState[] {
  if (states.length === 0) return [];
  const values = states.map((s) => s.measuredOutputLatencyMs).sort((a, b) => a - b);
  const mid = Math.floor(values.length / 2);
  const median =
    values.length % 2 === 0 ? (values[mid - 1]! + values[mid]!) / 2 : values[mid]!;
  return states.map((s) => ({
    ...s,
    delayTrimMs: clampTrim(s.delayTrimMs),
    skewWarning: Math.abs(s.measuredOutputLatencyMs - median) > SKEW_CEILING_MS,
  }));
}

/**
 * Subtract emitter/receiver output latency from a raw ToA so the layout
 * solver sees acoustic flight time only.
 */
export function compensateToaForLatency(
  rawToaHostMs: number,
  emitterLatencyMs: number,
  _receiverLatencyMs = 0,
): number {
  // Emitter schedule already delayed by its output latency; measured ToA
  // includes that delay. Remove emitter latency so distance ≈ flight time.
  return rawToaHostMs - emitterLatencyMs;
}
