import { encodeFramePacket, FramePacketizer, frameToPacket, type FrameEncoder } from "@swarm/core/stream";
export type EndReason = "host-stopped" | "source-ended" | "error";

export interface HostTransport {
  sendJson(msg: Record<string, unknown>): void;
  sendBinary(data: Uint8Array): void;
}

export const MIN_DELAY_MS = 150;
export const MAX_DELAY_MS = 500;
export const DEFAULT_DELAY_MS = 250;

const clampDelay = (ms: number) => Math.min(MAX_DELAY_MS, Math.max(MIN_DELAY_MS, ms));

/**
 * Host-side live stream controller: owns the stream lifecycle messages, frames
 * captured audio and relays it. Source-agnostic (tab capture or the native
 * desktop capture both feed `pushSamples`).
 */
export class LiveStreamHost {
  private id: string | null = null;
  private delay = DEFAULT_DELAY_MS;
  private packetizer = new FramePacketizer();
  private counter = 0;
  private readonly newId: () => string;

  constructor(
    private readonly deps: {
      transport: HostTransport;
      encoder: FrameEncoder;
      newId?: () => string;
    },
  ) {
    this.newId = deps.newId ?? (() => `stream-${Date.now().toString(36)}-${++this.counter}`);
  }

  get streamId(): string | null {
    return this.id;
  }

  get playoutDelayMs(): number {
    return this.delay;
  }

  begin(
    kind: "system-audio" | "browser-tab",
    delayMs: number = DEFAULT_DELAY_MS,
    codec: "pcm" | "opus" = "pcm",
  ): void {
    if (this.id) this.end("host-stopped");
    this.id = this.newId();
    this.delay = clampDelay(delayMs);
    this.packetizer = new FramePacketizer();
    this.deps.transport.sendJson({
      type: "stream.start",
      streamId: this.id,
      sourceKind: kind,
      codec,
      frameMs: 20,
      sampleRate: 48000,
      channels: 2,
      playoutDelayMs: this.delay,
    });
  }

  /** Interleaved 48 kHz stereo f32 from the capture source. */
  pushSamples(samples: Float32Array, hostMs: number): void {
    if (!this.id) return;
    for (const f of this.packetizer.push(samples, hostMs)) {
      this.deps.transport.sendBinary(encodeFramePacket(frameToPacket(f, this.deps.encoder)));
    }
  }

  /** Interleaved 48 kHz stereo PCM16 little-endian from the native capture (any length). */
  pushPcm16(bytes: Uint8Array, hostMs: number): void {
    if (!this.id || bytes.byteLength < 2) return;
    const n = bytes.byteLength >> 1;
    const view = new DataView(bytes.buffer, bytes.byteOffset, n * 2);
    const f = new Float32Array(n);
    for (let i = 0; i < n; i++) f[i] = view.getInt16(i * 2, true) / 32768;
    this.pushSamples(f, hostMs);
  }

  /** Forward an already-framed wire packet (native capture encodes in Rust). */
  relayFrame(bytes: Uint8Array): void {
    if (this.id) this.deps.transport.sendBinary(bytes);
  }

  setDelay(ms: number): void {
    const next = clampDelay(ms);
    if (!this.id || next === this.delay) {
      if (!this.id) this.delay = next;
      return;
    }
    // Commit only once the send succeeds: a failed send must not leave the UI showing a
    // delay the room never received, and the retry must not hit the equality guard above.
    this.deps.transport.sendJson({ type: "stream.config", streamId: this.id, playoutDelayMs: next });
    this.delay = next;
  }

  /** A node's recommendation (stream.stats). Returns true if the host delay was raised. */
  onNodeStats(recommendedDelayMs: number, streamId?: string): boolean {
    if (!this.id || !Number.isFinite(recommendedDelayMs)) return false;
    // Stats can arrive late from a previous stream; never apply them to the current one.
    if (streamId !== undefined && streamId !== this.id) return false;
    const want = clampDelay(Math.ceil(recommendedDelayMs));
    if (want <= this.delay) return false;
    this.setDelay(want);
    return true;
  }

  end(reason: EndReason | "error"): void {
    if (!this.id) return;
    const streamId = this.id;
    this.id = null;
    this.deps.transport.sendJson({ type: "stream.stop", streamId, reason });
  }
}
