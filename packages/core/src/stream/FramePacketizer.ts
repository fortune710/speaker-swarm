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
  private readonly n: number;
  private readonly ch: number;
  private readonly msPerSample: number;
  private readonly stallMs: number;
  private buf: Float32Array;
  private bufLen = 0; // interleaved samples held
  private anchorMs: number | null = null;
  private emitted = 0; // frames per channel already emitted
  private seq = 0;
  private pendingDiscontinuity = false;

  constructor(opts: PacketizerOptions = {}) {
    this.n = opts.frameSamples ?? 960;
    this.ch = opts.channels ?? 2;
    this.msPerSample = 1000 / (opts.sampleRate ?? 48_000);
    this.stallMs = opts.stallMs ?? 50;
    this.buf = new Float32Array(this.n * this.ch * 2);
  }

  private position(): number {
    return this.emitted + this.bufLen / this.ch;
  }

  private ms(anchor: number, index: number): number {
    return anchor + index * this.msPerSample;
  }

  push(samples: Float32Array, hostMs: number): Frame[] {
    const usable = samples.length - (samples.length % this.ch);
    const pos = this.position();
    if (this.anchorMs === null) {
      this.anchorMs = hostMs - pos * this.msPerSample;
    } else if (Math.abs(hostMs - this.ms(this.anchorMs, pos)) > this.stallMs) {
      // The partial frame belongs to the old timeline.
      this.bufLen = 0;
      this.anchorMs = hostMs - this.emitted * this.msPerSample;
      this.pendingDiscontinuity = true;
    }
    this.append(samples.subarray(0, usable));
    const out: Frame[] = [];
    const step = this.n * this.ch;
    let off = 0;
    while (this.bufLen - off >= step) {
      out.push(this.make(this.buf.slice(off, off + step), false));
      off += step;
    }
    if (off > 0) {
      this.buf.copyWithin(0, off, this.bufLen);
      this.bufLen -= off;
    }
    return out;
  }

  private append(s: Float32Array): void {
    if (this.bufLen + s.length > this.buf.length) {
      const grown = new Float32Array(Math.max(this.buf.length * 2, this.bufLen + s.length));
      grown.set(this.buf.subarray(0, this.bufLen));
      this.buf = grown;
    }
    this.buf.set(s, this.bufLen);
    this.bufLen += s.length;
  }

  pushSilence(n: number): Frame[] {
    this.bufLen = 0; // an unfinished frame cannot be completed across silence
    return Array.from({ length: n }, () => this.make(new Float32Array(this.n * this.ch), true));
  }

  private make(samples: Float32Array, silence: boolean): Frame {
    const f: Frame = {
      seq: this.seq,
      captureHostMs: this.ms(this.anchorMs ?? 0, this.emitted),
      sampleIndex: this.emitted,
      samples,
      silence,
      discontinuity: this.pendingDiscontinuity,
    };
    this.pendingDiscontinuity = false;
    this.seq = (this.seq + 1) >>> 0;
    this.emitted += this.n;
    return f;
  }

  /** Start the timeline for a source that has produced no audio yet. */
  ensureAnchor(hostMs: number): void {
    if (this.anchorMs === null) this.anchorMs = hostMs - this.position() * this.msPerSample;
  }

  nextCaptureMs(): number | null {
    return this.anchorMs === null ? null : this.ms(this.anchorMs, this.position());
  }

  /** Buffered samples (per channel) not yet forming a full frame. */
  bufferedSamples(): number {
    return this.bufLen / this.ch;
  }

  setSeqForTest(seq: number): void {
    this.seq = seq >>> 0;
  }
}

export interface FrameEncoder {
  encode(samples: Float32Array): Uint8Array;
}

export function frameToPacket(f: Frame, enc: FrameEncoder): FramePacket {
  return {
    seq: f.seq,
    captureHostMs: f.captureHostMs,
    sampleIndex: f.sampleIndex,
    silence: f.silence,
    payload: f.silence ? new Uint8Array(0) : enc.encode(f.samples),
  };
}
