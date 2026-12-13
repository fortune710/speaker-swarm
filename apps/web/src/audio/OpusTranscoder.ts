import type { FramePacket } from "@swarm/core/stream";

/** Minimal slice of WebCodecs AudioDecoder / AudioData we depend on. */
export interface AudioDataLike {
  numberOfFrames: number;
  numberOfChannels: number;
  timestamp: number;
  copyTo(dest: Float32Array, opts: { planeIndex: number; format: "f32-planar" }): void;
  close(): void;
}
export interface AudioDecoderLike {
  configure(cfg: { codec: "opus"; sampleRate: number; numberOfChannels: number }): void;
  decode(chunk: unknown): void;
  close(): void;
  readonly state: string;
}
export interface TranscoderDeps {
  createDecoder(init: {
    output: (d: AudioDataLike) => void;
    error: (e: Error) => void;
  }): AudioDecoderLike;
  createChunk(init: { type: "key"; timestamp: number; data: Uint8Array }): unknown;
}

export function opusPlaybackSupported(g: { AudioDecoder?: unknown; EncodedAudioChunk?: unknown }): boolean {
  return typeof g.AudioDecoder === "function" && typeof g.EncodedAudioChunk === "function";
}

/**
 * Turns Opus frame packets into 16-bit PCM frame packets (same seq and
 * timestamps) so the worklet's jitter buffer stays codec-agnostic. WebCodecs is
 * async and unavailable inside AudioWorklet, hence this stage on the main thread.
 * Frames that fail to decode are dropped; the jitter buffer then conceals them.
 */
export class OpusTranscoder {
  constructor(
    _deps: TranscoderDeps,
    _onPacket: (p: FramePacket) => void,
    _onError?: (e: Error) => void,
  ) {}
  push(_p: FramePacket): void {
    throw new Error("not implemented");
  }
  close(): void {
    throw new Error("not implemented");
  }
  get pending(): number {
    throw new Error("not implemented");
  }
}
