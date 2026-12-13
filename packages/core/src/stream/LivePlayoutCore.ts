import type { FramePacket } from "./FramePacket";
import type { LiveJitterBuffer } from "./LiveJitterBuffer";

/**
 * Adapts the 20 ms frame buffer to the 128-sample render quanta an
 * AudioWorklet asks for. Pure and clock-injected so it is testable without a
 * browser; the worklet is a thin shell around it.
 */
export class LivePlayoutCore {
  constructor(
    _buffer: LiveJitterBuffer,
    _opts: { sampleRate?: number; channels?: number } = {},
  ) {}

  push(_p: FramePacket, _arrivalHostMs: number): void {
    throw new Error("not implemented");
  }

  /**
   * Fill `out` (one planar Float32Array per channel, all the same length).
   * `hostMsAtQuantumStart` is the host time of out[*][0].
   */
  render(_out: Float32Array[], _hostMsAtQuantumStart: number): void {
    throw new Error("not implemented");
  }
}
