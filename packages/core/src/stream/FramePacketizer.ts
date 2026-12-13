import type { FramePacket } from "./FramePacket";

export interface Frame {
  seq: number;
  captureHostMs: number;
  sampleIndex: number;
  /** Interleaved, frameSamples * channels long. */
  samples: Float32Array;
  silence: boolean;
  discontinuity: boolean;
}

export interface PacketizerOptions {
  frameSamples?: number;
  channels?: number;
  sampleRate?: number;
  /** Timestamp deviation that means the device stalled or the host clock stepped. */
  stallMs?: number;
}

/**
 * Cuts captured audio into fixed frames stamped with host time. Stamps derive
 * from the sample index (not the OS callback time), so spacing is exact; mirrors
 * the Rust `Packetizer` in swarm-capture.
 */
export class FramePacketizer {
  constructor(_opts: PacketizerOptions = {}) {}
  push(_samples: Float32Array, _hostMs: number): Frame[] {
    throw new Error("not implemented");
  }
  pushSilence(_n: number): Frame[] {
    throw new Error("not implemented");
  }
  ensureAnchor(_hostMs: number): void {
    throw new Error("not implemented");
  }
  nextCaptureMs(): number | null {
    throw new Error("not implemented");
  }
  bufferedSamples(): number {
    throw new Error("not implemented");
  }
  setSeqForTest(_seq: number): void {
    throw new Error("not implemented");
  }
}

export interface FrameEncoder {
  encode(samples: Float32Array): Uint8Array;
}

export function frameToPacket(_f: Frame, _enc: FrameEncoder): FramePacket {
  throw new Error("not implemented");
}
