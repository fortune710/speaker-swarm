import { encodePcm16Payload, type FramePacket } from "@swarm/core/stream";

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
const MAX_PENDING = 100;
const FRAME_US = 20_000;

export class OpusTranscoder {
  private decoder: AudioDecoderLike | null = null;
  private closed = false;
  /** ticket → packet awaiting decode. Tickets (not seq) key WebCodecs timestamps: seq wraps. */
  private readonly inflight = new Map<number, FramePacket>();
  private ticket = 0;

  constructor(
    private readonly deps: TranscoderDeps,
    private readonly onPacket: (p: FramePacket) => void,
    private readonly onError?: (e: Error) => void,
  ) {}

  get pending(): number {
    return this.inflight.size;
  }

  push(p: FramePacket): void {
    if (this.closed) return;
    if (p.silence) {
      this.onPacket(p);
      return;
    }
    const dec = this.ensureDecoder();
    const ticket = this.ticket++;
    this.inflight.set(ticket, p);
    // Bounded: a stalled decoder must not grow memory; oldest audio is the stalest.
    while (this.inflight.size > MAX_PENDING) {
      const oldest = this.inflight.keys().next().value as number;
      this.inflight.delete(oldest);
    }
    try {
      dec.decode(this.deps.createChunk({ type: "key", timestamp: ticket * FRAME_US, data: p.payload }));
    } catch (e) {
      this.fail(e as Error);
    }
  }

  private ensureDecoder(): AudioDecoderLike {
    if (this.decoder && this.decoder.state !== "closed") return this.decoder;
    const dec = this.deps.createDecoder({
      output: (d) => this.onOutput(d),
      error: (e) => this.fail(e),
    });
    dec.configure({ codec: "opus", sampleRate: 48_000, numberOfChannels: 2 });
    this.decoder = dec;
    return dec;
  }

  private onOutput(d: AudioDataLike): void {
    const ticket = Math.round(d.timestamp / FRAME_US);
    const meta = this.inflight.get(ticket);
    this.inflight.delete(ticket);
    try {
      if (!meta || this.closed) return;
      const n = d.numberOfFrames;
      const planes = [new Float32Array(n), new Float32Array(n)];
      for (let c = 0; c < 2; c++) {
        // Mono streams duplicate plane 0.
        d.copyTo(planes[c]!, { planeIndex: Math.min(c, d.numberOfChannels - 1), format: "f32-planar" });
      }
      const inter = new Float32Array(n * 2);
      for (let i = 0; i < n; i++) {
        inter[i * 2] = planes[0]![i]!;
        inter[i * 2 + 1] = planes[1]![i]!;
      }
      this.onPacket({ ...meta, payload: encodePcm16Payload(inter) });
    } finally {
      d.close();
    }
  }

  /** The decoder is closed by WebCodecs on error; pending frames are lost and concealed downstream. */
  private fail(e: Error): void {
    this.inflight.clear();
    try {
      this.decoder?.close();
    } catch {
      // already closed
    }
    this.decoder = null;
    this.onError?.(e);
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.inflight.clear();
    try {
      this.decoder?.close();
    } catch {
      // already closed
    }
    this.decoder = null;
  }
}
