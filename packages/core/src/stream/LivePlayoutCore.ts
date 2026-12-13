import type { FramePacket } from "./FramePacket";
import type { LiveJitterBuffer } from "./LiveJitterBuffer";

/**
 * Adapts the 20 ms frame buffer to the 128-sample render quanta an
 * AudioWorklet asks for. Pure and clock-injected so it is testable without a
 * browser; the worklet is a thin shell around it.
 */
export class LivePlayoutCore {
  private readonly msPerSample: number;
  private readonly channels: number;
  private current: Float32Array | null = null;
  private pos = 0;

  constructor(
    private readonly buffer: LiveJitterBuffer,
    opts: { sampleRate?: number; channels?: number; outputSampleRate?: number } = {},
  ) {
    this.msPerSample = 1000 / (opts.sampleRate ?? 48_000);
    this.channels = opts.channels ?? 2;
  }

  push(p: FramePacket, arrivalHostMs: number): void {
    this.buffer.push(p, arrivalHostMs);
  }

  /**
   * Fill `out` (one planar Float32Array per channel, all the same length).
   * `hostMsAtQuantumStart` is the host time of out[*][0]. A new frame is pulled
   * at the exact host time of its first output sample, so frame seams land on
   * the shared timeline whatever the quantum size.
   */
  render(out: Float32Array[], hostMsAtQuantumStart: number): void {
    const n = out[0]?.length ?? 0;
    for (let i = 0; i < n; i++) {
      if (!this.current || this.pos >= this.current.length / this.channels) {
        this.current = this.buffer.pull(hostMsAtQuantumStart + i * this.msPerSample).samples;
        this.pos = 0;
      }
      for (let c = 0; c < out.length; c++) {
        out[c]![i] = this.current[this.pos * this.channels + Math.min(c, this.channels - 1)] ?? 0;
      }
      this.pos++;
    }
  }
}
