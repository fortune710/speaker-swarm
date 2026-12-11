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
  private pending:
    | { hostTimeMs: number; positionMs: number }
    | null = null;
  private rate = 1;

  constructor(private readonly engine: AudioEngine = AudioEngine.get()) {}

  setBuffer(buffer: AudioBuffer): void {
    this.buffer = buffer;
  }

  setOutputOffset(ms: number): void {
    this.outputOffsetMs = ms;
  }

  private reading(): AudioTimestampReading {
    const ctx = this.engine.ctx;
    let performanceTime = performance.now();
    let contextTime = ctx.currentTime;
    const ts = (
      ctx as AudioContext & {
        getOutputTimestamp?: () => { contextTime: number; performanceTime: number };
      }
    ).getOutputTimestamp?.();
    if (ts?.performanceTime !== undefined && ts.contextTime !== undefined) {
      performanceTime = ts.performanceTime;
      contextTime = ts.contextTime;
    }
    return {
      contextTime,
      performanceTime,
      outputLatencySec: (ctx as AudioContext & { outputLatency?: number }).outputLatency ?? 0,
      baseLatencySec: ctx.baseLatency ?? 0,
    };
  }

  private hostOffsetMs(): number {
    // performance.now()+timeOrigin mapped — callers should pass synced offset via setHostOffset
    return this._hostOffsetMs;
  }

  private _hostOffsetMs = 0;

  setHostOffsetMs(offsetMs: number): void {
    this._hostOffsetMs = offsetMs;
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
    this.stopSource();
  }

  seek(hostTimeMs: number, positionMs: number): void {
    this.transport.apply({ kind: "seek", hostTimeMs, positionMs });
    if (this.transport.getState().playing) {
      void this.schedule(hostTimeMs, positionMs);
    }
  }

  private async schedule(hostTimeMs: number, positionMs: number): Promise<void> {
    if (this.engine.state === "suspended") {
      this.pending = { hostTimeMs, positionMs };
      await this.engine.unlock();
    }
    if (!this.buffer) return;

    this.stopSource();
    const reading = this.reading();
    let when = hostMsToContextTime(hostTimeMs, reading, {
      hostOffsetMs: this.hostOffsetMs(),
    });
    when -= this.outputOffsetMs / 1000;

    const offsetSec = Math.max(0, positionMs / 1000);
    const now = this.engine.ctx.currentTime;
    const src = this.engine.ctx.createBufferSource();
    src.buffer = this.buffer;
    src.playbackRate.value = this.rate;
    src.connect(this.engine.gain);

    if (when <= now) {
      // Late schedule: start mid-buffer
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
      const st = this.transport.getState();
      const hostNow =
        performance.now() + performance.timeOrigin + this._hostOffsetMs;
      void this.schedule(hostNow, this.transport.positionAt(hostNow));
      void st;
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

  getTransport(): Transport {
    return this.transport;
  }
}
