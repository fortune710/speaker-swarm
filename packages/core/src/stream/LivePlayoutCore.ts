import type { FramePacket } from "./FramePacket";
import type { LiveJitterBuffer } from "./LiveJitterBuffer";

/**
 * Adapts the 20 ms frame buffer to the render quanta an AudioWorklet asks for.
 * Pure and clock-injected so it is testable without a browser; the worklet is a
 * thin shell around it. If the AudioContext does not run at the stream rate
 * (44.1 kHz is common) frames are linearly resampled at playout.
 */
export class LivePlayoutCore {
  private readonly msPerOutSample: number;
  private readonly channels: number;
  /** Source samples consumed per output sample. */
  private readonly step: number;
  private current: Float32Array | null = null;
  /** Position within `current` in source samples; may be < 0 (between frames). */
  private pos = 0;
  private tail: number[] = [];

  constructor(
    private readonly buffer: LiveJitterBuffer,
    opts: { sampleRate?: number; channels?: number; outputSampleRate?: number } = {},
  ) {
    const srcRate = opts.sampleRate ?? 48_000;
    const outRate = opts.outputSampleRate ?? srcRate;
    this.msPerOutSample = 1000 / outRate;
    this.step = srcRate / outRate;
    this.channels = opts.channels ?? 2;
    this.tail = new Array<number>(this.channels).fill(0);
  }

  /** Drop the partially consumed frame and interpolation tail (call with the buffer's reset). */
  reset(): void {
    this.current = null;
    this.pos = 0;
    this.tail.fill(0);
  }

  push(p: FramePacket, arrivalHostMs: number): void {
    this.buffer.push(p, arrivalHostMs);
  }

  private frames(): number {
    return this.current ? this.current.length / this.channels : 0;
  }

  private sample(idx: number, ch: number): number {
    if (idx < 0) return this.tail[ch] ?? 0;
    return this.current?.[idx * this.channels + ch] ?? 0;
  }

  private advance(hostMs: number): void {
    if (this.current) {
      const last = this.frames() - 1;
      for (let c = 0; c < this.channels; c++) this.tail[c] = this.sample(last, c);
    }
    this.current = this.buffer.pull(hostMs).samples;
  }

  /**
   * Fill `out` (one planar Float32Array per channel, all the same length).
   * `hostMsAtQuantumStart` is the host time of out[*][0]. A new frame is pulled
   * at the exact host time of its first output sample, so frame seams land on
   * the shared timeline whatever the quantum size or output rate.
   */
  render(out: Float32Array[], hostMsAtQuantumStart: number): void {
    const n = out[0]?.length ?? 0;
    for (let i = 0; i < n; i++) {
      const hostMs = hostMsAtQuantumStart + i * this.msPerOutSample;
      if (!this.current) {
        this.advance(hostMs);
        this.pos = 0;
      }
      // Need samples floor(pos) and floor(pos)+1; the latter may be in the next frame.
      let k = Math.floor(this.pos);
      while (k + 1 >= this.frames() && this.step !== 1) {
        // Next frame needed to interpolate; consume this one.
        const len = this.frames();
        this.advance(hostMs);
        this.pos -= len;
        k = Math.floor(this.pos);
      }
      if (this.step === 1 && this.pos >= this.frames()) {
        this.advance(hostMs);
        this.pos = 0;
        k = 0;
      }
      const frac = this.pos - k;
      for (let c = 0; c < out.length; c++) {
        const ch = Math.min(c, this.channels - 1);
        const a = this.sample(k, ch);
        out[c]![i] = frac === 0 ? a : a + (this.sample(k + 1, ch) - a) * frac;
      }
      this.pos += this.step;
    }
  }
}
