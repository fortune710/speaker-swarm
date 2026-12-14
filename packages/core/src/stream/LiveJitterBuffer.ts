import { SlewController, type SlewConfig } from "../playback/SlewController";
import { PcmDecoder, type FrameDecoder } from "./codec";
import type { FramePacket } from "./FramePacket";
import { JitterEstimator } from "./JitterEstimator";

export type BufferState = "idle" | "filling" | "playing" | "rebuffering";
export type PullKind = "audio" | "concealed" | "fadeout" | "silence";
export type PushOutcome = "queued" | "duplicate" | "stale" | "invalid";

export interface PullResult {
  kind: PullKind;
  state: BufferState;
  /** Interleaved samples, exactly frameMs long. */
  samples: Float32Array;
  /** Host-time position (ms) of the first output sample. */
  positionMs: number;
  /** Playback-rate trim from the drift controller, in [0.999, 1.001]. */
  rate: number;
}

export interface BufferEvent {
  type: "started" | "buffering" | "recovered" | "resync" | "delay-changed";
  atMs: number;
}

export interface JitterBufferOptions {
  frameMs?: number;
  sampleRate?: number;
  channels?: number;
  playoutDelayMs?: number;
  /** Consecutive missing frames concealed before we fade out and rebuffer. */
  concealBudgetFrames?: number;
  maxQueueFrames?: number;
  farFutureMs?: number;
  /** Stamp deviation (ms) that is treated as a host clock step / stream restart. */
  timestampJumpMs?: number;
  outputOffsetMs?: number;
  decoder?: FrameDecoder;
  slew?: Partial<SlewConfig>;
  onEvent?: (e: BufferEvent) => void;
}

export interface BufferStats {
  pushed: number;
  duplicates: number;
  stale: number;
  invalid: number;
  overflow: number;
  played: number;
  concealed: number;
  rebuffers: number;
  resyncs: number;
  queueFrames: number;
  jitterMs: number;
  playoutDelayMs: number;
  playheadErrorMs: number;
  rate: number;
}

export const DEFAULT_PLAYOUT_DELAY_MS = 250;
export const MIN_PLAYOUT_DELAY_MS = 150;
export const MAX_PLAYOUT_DELAY_MS = 500;

const FADE_MS = 10;
/** Gaps longer than this are a suspended node: skip the fade (nothing is playing). */
const LONG_GAP_MS = 1000;

interface Decoded {
  data: Float32Array;
  concealed: boolean;
}

const clampDelay = (ms: number) =>
  Math.min(MAX_PLAYOUT_DELAY_MS, Math.max(MIN_PLAYOUT_DELAY_MS, ms));

/**
 * Live-stream playout buffer. Frames are played on the shared host timeline at
 * `captureHostMs + playoutDelayMs` (the same constant on every node), so the
 * buffer's job is to have each frame decoded and ready when it falls due:
 * reorder, dedupe, conceal short gaps, and on a real outage fade out, hold
 * silence, drop the stale backlog, and rejoin exactly on the timeline.
 *
 * Pull-driven and clock-free: callers pass host time, so it is deterministic
 * to test and identical in a worklet or a Node test.
 */
export class LiveJitterBuffer {
  private readonly frameMs: number;
  private readonly sr: number;
  private readonly ch: number;
  /** Samples per channel per frame. */
  private readonly n: number;
  private readonly budget: number;
  private readonly maxQueue: number;
  private readonly farFutureMs: number;
  private readonly jumpMs: number;
  private readonly decoder: FrameDecoder;
  private readonly slew: SlewController;
  private readonly estimator = new JitterEstimator();
  private readonly onEvent?: (e: BufferEvent) => void;

  private delayMs: number;
  private outputOffsetMs: number;
  private _state: BufferState = "idle";
  private anchor: { seq: number; captureMs: number } | null = null;
  private lastExt: number | null = null;
  private readonly queue = new Map<number, FramePacket>();
  private readonly cache = new Map<number, Decoded>();
  private nextToProcess: number | null = null;
  private consecutiveMissing = 0;
  private playhead = 0;
  private pendingHop = false;
  private rate = 1;
  private errorMs = 0;
  private counters = {
    pushed: 0,
    duplicates: 0,
    stale: 0,
    invalid: 0,
    overflow: 0,
    played: 0,
    concealed: 0,
    rebuffers: 0,
    resyncs: 0,
  };

  constructor(opts: JitterBufferOptions = {}) {
    this.frameMs = opts.frameMs ?? 20;
    this.sr = opts.sampleRate ?? 48_000;
    this.ch = opts.channels ?? 2;
    this.n = Math.round((this.frameMs * this.sr) / 1000);
    this.budget = opts.concealBudgetFrames ?? 3;
    this.maxQueue = opts.maxQueueFrames ?? 200;
    this.farFutureMs = opts.farFutureMs ?? 1000;
    this.jumpMs = opts.timestampJumpMs ?? 100;
    this.delayMs = clampDelay(opts.playoutDelayMs ?? DEFAULT_PLAYOUT_DELAY_MS);
    this.outputOffsetMs = opts.outputOffsetMs ?? 0;
    this.decoder = opts.decoder ?? new PcmDecoder(this.n * this.ch);
    this.slew = new SlewController(opts.slew);
    this.onEvent = opts.onEvent;
  }

  get state(): BufferState {
    return this._state;
  }

  get playoutDelayMs(): number {
    return this.delayMs;
  }

  // ───────────── ingest ─────────────

  push(p: FramePacket, arrivalMs: number): PushOutcome {
    this.counters.pushed++;
    if (
      !Number.isFinite(p.captureHostMs) ||
      !Number.isFinite(arrivalMs) ||
      p.captureHostMs > arrivalMs + this.farFutureMs
    ) {
      this.counters.invalid++;
      return "invalid";
    }
    const ext = this.unwrap(p.seq);

    if (!this.anchor) {
      this.anchor = { seq: ext, captureMs: p.captureHostMs };
      this._state = "filling";
    } else if (Math.abs(p.captureHostMs - this.predictedCapture(ext)) > this.jumpMs) {
      // An already-expired packet must not re-anchor the timeline: that would discard the
      // queued frames of the current one. Only a timely packet can establish a new timeline.
      if (p.captureHostMs + this.frameMs + this.delayMs - this.outputOffsetMs <= arrivalMs) {
        this.counters.stale++;
        return "stale";
      }
      this.restream(ext, p.captureHostMs, arrivalMs);
    }

    this.estimator.observe(arrivalMs - p.captureHostMs, arrivalMs);

    const windowEnd = p.captureHostMs + this.frameMs + this.delayMs - this.outputOffsetMs;
    if (windowEnd <= arrivalMs || (this.nextToProcess !== null && ext < this.nextToProcess)) {
      this.counters.stale++;
      return "stale";
    }
    if (this.queue.has(ext)) {
      this.counters.duplicates++;
      return "duplicate";
    }
    this.queue.set(ext, p);
    if (this.lastExt === null || ext > this.lastExt) this.lastExt = ext;
    while (this.queue.size > this.maxQueue) {
      let oldest = Infinity;
      for (const k of this.queue.keys()) if (k < oldest) oldest = k;
      this.queue.delete(oldest);
      this.counters.overflow++;
    }
    return "queued";
  }

  private unwrap(seq: number): number {
    if (this.lastExt === null) return seq >>> 0;
    const delta = ((seq >>> 0) - (this.lastExt >>> 0)) | 0;
    return this.lastExt + delta;
  }

  private predictedCapture(ext: number): number {
    const a = this.anchor!;
    return a.captureMs + (ext - a.seq) * this.frameMs;
  }

  /** Host clock step or stream restart: old frames no longer line up. */
  private restream(ext: number, captureMs: number, nowMs: number): void {
    this.queue.clear();
    this.cache.clear();
    this.anchor = { seq: ext, captureMs };
    this.lastExt = ext;
    this.nextToProcess = null;
    this.consecutiveMissing = 0;
    this.counters.resyncs++;
    this.emit("resync", nowMs);
    if (this._state === "playing") this.pendingHop = true;
  }

  // ───────────── playout ─────────────

  pull(nowMs: number): PullResult {
    const target = nowMs - this.delayMs + this.outputOffsetMs;
    if (this._state === "idle") return this.silence("idle", target);

    if (this._state === "filling" || this._state === "rebuffering") {
      return this.tryStart(target, nowMs);
    }

    // playing
    if (this.pendingHop) {
      return this.hop(nowMs, target, "conceal");
    }
    const error = this.playhead - target;
    this.errorMs = error;
    const { rate, hardResync } = this.slew.update(error);
    this.rate = rate;
    if (hardResync) {
      this.counters.resyncs++;
      this.emit("resync", nowMs);
      return this.hop(nowMs, target, Math.abs(error) > LONG_GAP_MS ? "none" : "render");
    }

    const pos = this.playhead;
    const { out, concealedInWindow, exceeded } = this.renderWindow(pos, rate);
    this.playhead += this.frameMs * rate;
    this.counters.played++;
    if (exceeded) {
      this.rampOut(out);
      this.enterRebuffer(nowMs, true);
      return { kind: "fadeout", state: this._state, samples: out, positionMs: pos, rate };
    }
    this.discardBefore(this.frameIndex(this.playhead));
    return {
      kind: concealedInWindow ? "concealed" : "audio",
      state: "playing",
      samples: out,
      positionMs: pos,
      rate,
    };
  }

  private tryStart(target: number, nowMs: number): PullResult {
    const q = this.framePos(target);
    const fa = Math.floor(q);
    this.discardBefore(fa);
    const { lastFrame } = this.window(q, 1);
    for (let e = fa; e <= lastFrame; e++) {
      if (!this.queue.has(e)) return this.silence(this._state, target);
    }
    const wasRebuffer = this._state === "rebuffering";
    this._state = "playing";
    this.playhead = target;
    this.nextToProcess = fa;
    this.consecutiveMissing = 0;
    this.decoder.reset();
    this.slew.reset();
    this.rate = 1;
    this.errorMs = 0;
    this.emit(wasRebuffer ? "recovered" : "started", nowMs);

    const { out } = this.renderWindow(this.playhead, 1);
    this.rampIn(out);
    const pos = this.playhead;
    this.playhead += this.frameMs;
    this.counters.played++;
    this.discardBefore(this.frameIndex(this.playhead));
    return { kind: "audio", state: "playing", samples: out, positionMs: pos, rate: 1 };
  }

  /** Leave PLAYING cleanly: fade the current window out and wait to rejoin. */
  private hop(nowMs: number, target: number, mode: "render" | "conceal" | "none"): PullResult {
    this.pendingHop = false;
    let out: Float32Array;
    let kind: PullKind = "fadeout";
    if (mode === "render") {
      out = this.renderWindow(this.playhead, this.rate).out;
      this.rampOut(out);
    } else if (mode === "conceal") {
      out = this.decoder.conceal();
      this.rampOut(out);
    } else {
      out = new Float32Array(this.n * this.ch);
      kind = "silence";
    }
    const pos = this.playhead;
    this.enterRebuffer(nowMs, false);
    return { kind, state: this._state, samples: out, positionMs: pos, rate: 1 };
  }

  private enterRebuffer(nowMs: number, outage: boolean): void {
    this._state = "rebuffering";
    this.cache.clear();
    this.nextToProcess = null;
    this.consecutiveMissing = 0;
    this.pendingHop = false;
    this.decoder.reset();
    this.slew.reset();
    this.rate = 1;
    this.errorMs = 0;
    if (outage) {
      this.counters.rebuffers++;
      this.emit("buffering", nowMs);
    }
  }

  private silence(state: BufferState, target: number): PullResult {
    return {
      kind: "silence",
      state,
      samples: new Float32Array(this.n * this.ch),
      positionMs: target,
      rate: 1,
    };
  }

  // ───────────── window rendering ─────────────

  /** Fractional frame index of a host time, snapped to kill float noise. */
  private framePos(ms: number): number {
    const a = this.anchor!;
    const q = a.seq + (ms - a.captureMs) / this.frameMs;
    return Math.round(q * 1e6) / 1e6;
  }

  private frameIndex(ms: number): number {
    return Math.floor(this.framePos(ms));
  }

  /** First/last frame touched by an output window starting at frame position q. */
  private window(q: number, rate: number): { lastFrame: number } {
    const sLast = this.snap(q * this.n + (this.n - 1) * rate);
    const fl = Math.floor(sLast);
    const needed = sLast - fl > 1e-9 ? fl + 1 : fl;
    return { lastFrame: Math.floor(needed / this.n) };
  }

  private snap(s: number): number {
    const r = Math.round(s);
    return Math.abs(s - r) < 1e-6 ? r : s;
  }

  private renderWindow(
    posMs: number,
    rate: number,
  ): { out: Float32Array; concealedInWindow: boolean; exceeded: boolean } {
    const q = this.framePos(posMs);
    const fa = Math.floor(q);
    const { lastFrame } = this.window(q, rate);
    let exceeded = false;
    let concealedInWindow = false;
    if (this.nextToProcess === null) this.nextToProcess = fa;
    for (let e = this.nextToProcess; e <= lastFrame; e++) {
      if (this.process(e)) exceeded = true;
      this.nextToProcess = e + 1;
    }
    for (let e = fa; e <= lastFrame; e++) {
      if (this.cache.get(e)?.concealed) concealedInWindow = true;
    }
    const out = new Float32Array(this.n * this.ch);
    const base = q * this.n;
    for (let i = 0; i < this.n; i++) {
      const s = this.snap(base + i * rate);
      const fi = Math.floor(s / this.n);
      const j = s - fi * this.n;
      const j0 = Math.floor(j);
      const frac = j - j0;
      for (let c = 0; c < this.ch; c++) {
        const a = this.sample(fi, j0, c);
        out[i * this.ch + c] =
          frac > 1e-9
            ? a +
              (this.sample(j0 + 1 < this.n ? fi : fi + 1, (j0 + 1) % this.n, c) - a) * frac
            : a;
      }
    }
    return { out, concealedInWindow, exceeded };
  }

  private sample(frame: number, idx: number, c: number): number {
    return this.cache.get(frame)?.data[idx * this.ch + c] ?? 0;
  }

  /** Decode (or conceal) one frame, in order so stateful codecs stay correct. */
  private process(e: number): boolean {
    const pkt = this.queue.get(e);
    if (pkt) {
      try {
        // A silence marker also clears concealment history, so a packet lost right after it
        // is concealed as silence rather than replaying pre-silence audio.
        if (pkt.silence) this.decoder.reset();
        const data = pkt.silence ? new Float32Array(this.n * this.ch) : this.decoder.decode(pkt.payload);
        this.cache.set(e, { data, concealed: false });
        this.consecutiveMissing = 0;
        return false;
      } catch {
        // undecodable payload is treated exactly like a lost packet
      }
    }
    this.consecutiveMissing++;
    this.counters.concealed++;
    this.cache.set(e, { data: this.decoder.conceal(), concealed: true });
    return this.consecutiveMissing > this.budget;
  }

  private discardBefore(frame: number): void {
    for (const k of this.queue.keys()) if (k < frame) this.queue.delete(k);
    for (const k of this.cache.keys()) if (k < frame) this.cache.delete(k);
  }

  private rampOut(out: Float32Array): void {
    const len = Math.min(this.n, Math.round((FADE_MS * this.sr) / 1000));
    for (let i = 0; i < this.n; i++) {
      const g = i < len ? 1 - (i + 1) / len : 0;
      for (let c = 0; c < this.ch; c++) out[i * this.ch + c]! *= g;
    }
  }

  private rampIn(out: Float32Array): void {
    const len = Math.min(this.n, Math.round((FADE_MS * this.sr) / 1000));
    for (let i = 0; i < len; i++) {
      const g = i / len;
      for (let c = 0; c < this.ch; c++) out[i * this.ch + c]! *= g;
    }
  }

  // ───────────── control / introspection ─────────────

  setPlayoutDelay(ms: number, nowMs: number): void {
    const next = clampDelay(ms);
    if (next === this.delayMs) return;
    this.delayMs = next;
    this.emit("delay-changed", nowMs);
    if (this._state === "playing") this.pendingHop = true;
  }

  setOutputOffsetMs(ms: number): void {
    this.outputOffsetMs = ms;
  }

  recommendedDelayMs(nowMs: number): number {
    return this.estimator.recommendedDelayMs(nowMs);
  }

  stats(): BufferStats {
    return {
      ...this.counters,
      queueFrames: this.queue.size,
      jitterMs: this.estimator.jitterMs(),
      playoutDelayMs: this.delayMs,
      playheadErrorMs: this.errorMs,
      rate: this.rate,
    };
  }

  reset(): void {
    this.queue.clear();
    this.cache.clear();
    this.anchor = null;
    this.lastExt = null;
    this.nextToProcess = null;
    this.consecutiveMissing = 0;
    this.pendingHop = false;
    this._state = "idle";
    this.decoder.reset();
    this.slew.reset();
    this.rate = 1;
    this.errorMs = 0;
  }

  private emit(type: BufferEvent["type"], atMs: number): void {
    this.onEvent?.({ type, atMs });
  }
}
