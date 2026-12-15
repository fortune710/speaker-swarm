import { SlewController } from "@swarm/core/playback";

import type { PlayerPort } from "./PlayerPort";

export type DriftAction = "skip" | "hold" | "slew" | "resync";

export interface DriftSample {
  errorMs: number;
  rate: number;
  action: Exclude<DriftAction, "skip">;
}

export interface DriftLoopOptions {
  player: PlayerPort;
  /** Local clock in ms. */
  now: () => number;
  /** Where the shared timeline says the media should be at a local time. */
  expectedPositionMs: (nowLocalMs: number) => number;
  onSample?: (sample: DriftSample) => void;
  slew?: SlewController;
  intervalMs?: number;
  /** Ignore samples this long after a seek (seek latency reads as drift). */
  settleAfterSeekMs?: number;
  /** Minimum time between hard resyncs, so a stubborn error cannot cause a seek storm. */
  minHardResyncGapMs?: number;
  warn?: (message: string) => void;
  /** Timer injection for tests: returns a cancel function. */
  schedule?: (fn: () => void, ms: number) => () => void;
}

const defaultSchedule = (fn: () => void, ms: number): (() => void) => {
  const id = setInterval(fn, ms);
  return () => clearInterval(id);
};

/**
 * Keeps one player on the shared timeline: small errors are absorbed by
 * nudging the playback rate (PI controller from @swarm/core), large errors by
 * a rate-limited hard seek. State lives here, not in React.
 */
export class DriftLoop {
  private readonly slew: SlewController;
  private readonly intervalMs: number;
  private readonly settleMs: number;
  private readonly minGapMs: number;
  private readonly schedule: (fn: () => void, ms: number) => () => void;
  private cancelTimer: (() => void) | null = null;
  private lastSeekAt = Number.NEGATIVE_INFINITY;
  private lastHardSeekAt = Number.NEGATIVE_INFINITY;
  private seeking = false;
  private lastRate = 1;
  private warnedNullLatency = false;

  constructor(private readonly opts: DriftLoopOptions) {
    this.slew = opts.slew ?? new SlewController();
    this.intervalMs = opts.intervalMs ?? 250;
    this.settleMs = opts.settleAfterSeekMs ?? 500;
    this.minGapMs = opts.minHardResyncGapMs ?? 1000;
    this.schedule = opts.schedule ?? defaultSchedule;
  }

  start(): void {
    if (this.cancelTimer) return;
    this.cancelTimer = this.schedule(() => this.tick(), this.intervalMs);
  }

  stop(): void {
    this.cancelTimer?.();
    this.cancelTimer = null;
  }

  /** Tell the loop the player was just seeked by someone else (ignore samples while it settles). */
  markSeek(): void {
    this.lastSeekAt = this.opts.now();
  }

  /** One control step. Public so tests and callers can drive it directly. */
  tick(): { action: DriftAction; errorMs?: number } {
    const { player } = this.opts;
    const status = player.getStatus();
    if (
      player.isDisposed ||
      !status ||
      !status.isLoaded ||
      status.isBuffering ||
      status.didJustFinish ||
      !status.playing ||
      !player.isPlayIntended ||
      this.seeking
    ) {
      return { action: "skip" };
    }

    const now = this.opts.now();
    if (now - this.lastSeekAt < this.settleMs) return { action: "skip" };

    const latency = this.latency(player);
    const expected = this.opts.expectedPositionMs(now + latency);
    if (!Number.isFinite(expected)) return { action: "skip" };
    const errorMs = player.getPositionMs() - expected;

    const { rate, hardResync } = this.slew.update(errorMs);
    if (hardResync) {
      if (now - this.lastHardSeekAt < this.minGapMs) return { action: "skip", errorMs };
      this.lastSeekAt = now;
      this.lastHardSeekAt = now;
      this.seeking = true;
      this.setRate(1);
      void player.seekToMs(expected).finally(() => {
        this.seeking = false;
      });
      this.opts.onSample?.({ errorMs, rate: 1, action: "resync" });
      return { action: "resync", errorMs };
    }

    this.setRate(rate);
    const action = Math.abs(rate - 1) < 1e-9 ? "hold" : "slew";
    this.opts.onSample?.({ errorMs, rate, action });
    return { action, errorMs };
  }

  private setRate(rate: number): void {
    if (Math.abs(rate - this.lastRate) < 1e-7) return;
    this.lastRate = rate;
    this.opts.player.setRate(rate);
  }

  private latency(player: PlayerPort): number {
    const latency = player.getOutputLatencyMs();
    if (latency === null) {
      if (!this.warnedNullLatency) {
        this.warnedNullLatency = true;
        (this.opts.warn ?? console.warn)("[drift] output latency unavailable; assuming 0 ms");
      }
      return 0;
    }
    return latency;
  }
}
