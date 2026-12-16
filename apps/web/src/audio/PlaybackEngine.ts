import {
  SlewController,
  Transport,
  hostMsToContextTime,
  type AudioTimestampReading,
} from "@swarm/core";
import { AudioEngine } from "./AudioEngine";

/**
 * Schedules AudioBufferSourceNode playback on the host timeline with
 * latency compensation and PI rate slewing.
 */
export class PlaybackEngine {
  private readonly transport = new Transport();
  private readonly slew = new SlewController();
  private source: AudioBufferSourceNode | null = null;
  private buffer: AudioBuffer | null = null;
  private outputOffsetMs = 0;
  private pending: { hostTimeMs: number; positionMs: number } | null = null;
  private rate = 1;
  private _hostOffsetMs = 0;
  /** True when reading() used getOutputTimestamp (already output-aligned). */
  private usedOutputTimestamp = false;

  constructor(private readonly engine: AudioEngine = AudioEngine.get()) {}

  setBuffer(buffer: AudioBuffer): void {
    this.buffer = buffer;
  }

  setOutputOffset(ms: number): void {
    this.outputOffsetMs = ms;
  }

  setHostOffsetMs(offsetMs: number): void {
    this._hostOffsetMs = offsetMs;
  }

  private reading(): AudioTimestampReading {
    const ctx = this.engine.ctx;
    let performanceTime = performance.now();
    let contextTime = ctx.currentTime;
    this.usedOutputTimestamp = false;
    const ts = (
      ctx as AudioContext & {
        getOutputTimestamp?: () => { contextTime: number; performanceTime: number };
      }
    ).getOutputTimestamp?.();
    if (ts?.performanceTime !== undefined && ts.contextTime !== undefined) {
      performanceTime = ts.performanceTime;
      contextTime = ts.contextTime;
      this.usedOutputTimestamp = true;
    }
    // Only apply base/output latency when NOT using getOutputTimestamp,
    // which already maps to device-output performance time.
    return {
      contextTime,
      performanceTime,
      outputLatencySec: this.usedOutputTimestamp
        ? 0
        : ((ctx as AudioContext & { outputLatency?: number }).outputLatency ?? 0),
      baseLatencySec: this.usedOutputTimestamp ? 0 : (ctx.baseLatency ?? 0),
    };
  }

  async play(opts: {
    assetId: string;
    hostTimeMs: number;
    positionMs: number;
  }): Promise<void> {
    this.transport.apply({
      kind: "play",
      assetId: opts.assetId,
      hostTimeMs: opts.hostTimeMs,
      positionMs: opts.positionMs,
    });
    await this.schedule(opts.hostTimeMs, opts.positionMs);
  }

  pause(hostTimeMs: number, positionMs: number): void {
    this.transport.apply({ kind: "pause", hostTimeMs, positionMs });
    this.stop();
  }

  seek(hostTimeMs: number, positionMs: number): void {
    this.transport.apply({ kind: "seek", hostTimeMs, positionMs });
    if (this.transport.getState().playing) {
      void this.schedule(hostTimeMs, positionMs);
    }
  }

  private async schedule(hostTimeMs: number, positionMs: number): Promise<void> {
    const request = { hostTimeMs, positionMs };
    this.pending = request;
    if (this.engine.state === "suspended") {
      await this.engine.unlock();
    }
    // Cancelled (stop/dispose) or superseded while unlocking.
    if (this.pending !== request) return;
    if (!this.buffer) return;

    this.stopSource();
    const reading = this.reading();
    let when = hostMsToContextTime(hostTimeMs, reading, {
      hostOffsetMs: this._hostOffsetMs,
    });
    when -= this.outputOffsetMs / 1000;

    const offsetSec = Math.max(0, positionMs / 1000);
    const now = this.engine.ctx.currentTime;
    const src = this.engine.ctx.createBufferSource();
    src.buffer = this.buffer;
    src.playbackRate.value = this.rate;
    src.connect(this.engine.gain);
    // Unmodified program audio for the energy reader (before the surround gains).
    src.connect(this.engine.programTap);

    if (when <= now) {
      const lateSec = now - when;
      const startOffset = offsetSec + lateSec;
      if (startOffset >= this.buffer.duration) return;
      src.start(0, startOffset);
    } else {
      src.start(when, offsetSec);
    }
    this.source = src;
    this.pending = null;
  }

  /** Drive slew from measured vs desired position error (ms). */
  tickSlew(errorMs: number): void {
    const { rate, hardResync } = this.slew.update(errorMs);
    this.rate = rate;
    if (this.source) this.source.playbackRate.value = rate;
    if (hardResync) {
      // ClockService offset maps performance.now()-domain local ms ↔ host ms.
      const localPerfMs = performance.now();
      const hostNow = localPerfMs + this._hostOffsetMs;
      void this.schedule(hostNow, this.transport.positionAt(hostNow));
    }
  }

  private stopSource(): void {
    try {
      this.source?.stop();
    } catch {
      // already stopped
    }
    this.source?.disconnect();
    this.source = null;
  }

  /** Stop and release the transport source and cancel any pending start. */
  dispose(): void {
    this.pending = null;
    this.buffer = null;
    this.stopSource();
  }

  /** Stop audible playback without discarding the loaded buffer. */
  stop(): void {
    this.pending = null;
    this.stopSource();
  }

  getTransport(): Transport {
    return this.transport;
  }
}
