import type { FrameDecoder } from "./codec";
import type { FramePacket } from "./FramePacket";
import type { SlewConfig } from "../playback/SlewController";

export type BufferState = "idle" | "filling" | "playing" | "rebuffering";
export type PullKind = "audio" | "concealed" | "fadeout" | "silence";
export type PushOutcome = "queued" | "duplicate" | "stale" | "invalid";

export interface PullResult {
  kind: PullKind;
  state: BufferState;
  /** Interleaved samples, exactly frameMs long. */
  samples: Float32Array;
  /** Host-time position (ms) of the first output sample. */
  positionMs: number;
  /** Playback-rate trim from the drift controller, in [0.999, 1.001]. */
  rate: number;
}

export interface BufferEvent {
  type: "started" | "buffering" | "recovered" | "resync" | "delay-changed";
  atMs: number;
}

export interface JitterBufferOptions {
  frameMs?: number;
  sampleRate?: number;
  channels?: number;
  playoutDelayMs?: number;
  concealBudgetFrames?: number;
  maxQueueFrames?: number;
  farFutureMs?: number;
  outputOffsetMs?: number;
  decoder?: FrameDecoder;
  slew?: Partial<SlewConfig>;
  onEvent?: (e: BufferEvent) => void;
}

export interface BufferStats {
  pushed: number;
  duplicates: number;
  stale: number;
  invalid: number;
  overflow: number;
  played: number;
  concealed: number;
  rebuffers: number;
  resyncs: number;
  queueFrames: number;
  jitterMs: number;
  playoutDelayMs: number;
  playheadErrorMs: number;
  rate: number;
}

export const DEFAULT_PLAYOUT_DELAY_MS = 250;
export const MIN_PLAYOUT_DELAY_MS = 150;
export const MAX_PLAYOUT_DELAY_MS = 500;

export class LiveJitterBuffer {
  constructor(_opts: JitterBufferOptions = {}) {}
  get state(): BufferState {
    throw new Error("not implemented");
  }
  get playoutDelayMs(): number {
    throw new Error("not implemented");
  }
  push(_p: FramePacket, _arrivalMs: number): PushOutcome {
    throw new Error("not implemented");
  }
  pull(_nowMs: number): PullResult {
    throw new Error("not implemented");
  }
  setPlayoutDelay(_ms: number, _nowMs: number): void {
    throw new Error("not implemented");
  }
  setOutputOffsetMs(_ms: number): void {
    throw new Error("not implemented");
  }
  recommendedDelayMs(_nowMs: number): number {
    throw new Error("not implemented");
  }
  stats(): BufferStats {
    throw new Error("not implemented");
  }
  reset(): void {
    throw new Error("not implemented");
  }
}
