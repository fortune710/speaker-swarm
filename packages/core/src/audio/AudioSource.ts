/** Transport-agnostic audio source abstraction (preloaded or live). */
export interface AudioSourceMeta {
  id: string;
  mime?: string;
  durationMs?: number;
  bytes?: number;
}

export type AudioSourceState = "idle" | "loading" | "ready" | "failed" | "ended";

export interface AudioSource {
  readonly meta: AudioSourceMeta;
  readonly state: AudioSourceState;
  load(): Promise<void>;
  /** PCM frames for tests / worklets; undefined for opaque decoded buffers. */
  getPcm?(): Float32Array | undefined;
  /** Opaque decoded handle (e.g. AudioBuffer) for browser engines. */
  getDecoded?(): unknown;
  dispose(): void;
}

export class PreloadedAssetSource implements AudioSource {
  state: AudioSourceState = "idle";
  private pcm: Float32Array | undefined;
  private decoded: unknown;
  private error: string | undefined;

  constructor(
    public readonly meta: AudioSourceMeta,
    private readonly fetchBytes: () => Promise<ArrayBuffer>,
    private readonly decode: (buf: ArrayBuffer) => Promise<{
      pcm?: Float32Array;
      decoded?: unknown;
      durationMs?: number;
    }>,
  ) {}

  async load(): Promise<void> {
    this.state = "loading";
    try {
      const buf = await this.fetchBytes();
      const result = await this.decode(buf);
      this.pcm = result.pcm;
      this.decoded = result.decoded;
      if (result.durationMs !== undefined) {
        (this.meta as { durationMs?: number }).durationMs = result.durationMs;
      }
      (this.meta as { bytes?: number }).bytes = buf.byteLength;
      this.state = "ready";
    } catch (err) {
      this.error = err instanceof Error ? err.message : String(err);
      this.state = "failed";
      throw err;
    }
  }

  getPcm(): Float32Array | undefined {
    return this.pcm;
  }

  getDecoded(): unknown {
    return this.decoded;
  }

  getError(): string | undefined {
    return this.error;
  }

  dispose(): void {
    this.pcm = undefined;
    this.decoded = undefined;
    this.state = "idle";
  }
}

/** Stub live source for tests — Phase 2 will replace with real streaming. */
export class StubLiveSource implements AudioSource {
  state: AudioSourceState = "idle";
  private chunks: Float32Array[] = [];

  constructor(
    public readonly meta: AudioSourceMeta,
    private readonly chunkFactory: () => Float32Array,
  ) {}

  async load(): Promise<void> {
    this.state = "loading";
    this.chunks.push(this.chunkFactory());
    this.state = "ready";
  }

  pullChunk(): Float32Array {
    const next = this.chunkFactory();
    this.chunks.push(next);
    return next;
  }

  getPcm(): Float32Array | undefined {
    if (this.chunks.length === 0) return undefined;
    const total = this.chunks.reduce((n, c) => n + c.length, 0);
    const out = new Float32Array(total);
    let o = 0;
    for (const c of this.chunks) {
      out.set(c, o);
      o += c.length;
    }
    return out;
  }

  dispose(): void {
    this.chunks = [];
    this.state = "ended";
  }
}
