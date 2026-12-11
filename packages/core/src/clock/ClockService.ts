import { ClockEstimator } from "./estimator";
import type { NtpSample } from "./ntp";

export interface ClockTransport {
  sendPing(t0: number): void;
  onPong(handler: (sample: Omit<NtpSample, "t3"> & { t3?: number }) => void): void;
  offPong?(): void;
}

export interface InjectableClock {
  now(): number;
}

export interface ClockServiceOptions {
  transport: ClockTransport;
  clock?: InjectableClock;
  burstIntervalMs?: number;
  steadyIntervalMs?: number;
  burstDurationMs?: number;
  windowSize?: number;
}

/**
 * Continuous NTP-style sync. Bursts on join/reconnect, eases to steady-state.
 * Shared reference is whatever the transport's t1/t2 represent (signaling
 * server monotonic clock per owner decision DEF-196).
 */
export class ClockService {
  private readonly transport: ClockTransport;
  private readonly clock: InjectableClock;
  private readonly estimator: ClockEstimator;
  private readonly burstIntervalMs: number;
  private readonly steadyIntervalMs: number;
  private readonly burstDurationMs: number;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private startedAt = 0;
  private running = false;
  private pendingT0 = new Map<number, number>();

  constructor(opts: ClockServiceOptions) {
    this.transport = opts.transport;
    this.clock = opts.clock ?? { now: () => Date.now() };
    this.burstIntervalMs = opts.burstIntervalMs ?? 200;
    this.steadyIntervalMs = opts.steadyIntervalMs ?? 7000;
    this.burstDurationMs = opts.burstDurationMs ?? 4000;
    this.estimator = new ClockEstimator({ windowSize: opts.windowSize ?? 24 });
  }

  start(): void {
    if (this.running) return;
    this.running = true;
    this.startedAt = this.clock.now();
    this.transport.onPong((msg) => {
      const t3 = this.clock.now();
      this.estimator.push({ t0: msg.t0, t1: msg.t1, t2: msg.t2, t3 });
      this.pendingT0.delete(msg.t0);
    });
    this.scheduleNext(0);
  }

  stop(): void {
    this.running = false;
    if (this.timer !== null) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    this.transport.offPong?.();
    this.pendingT0.clear();
  }

  private scheduleNext(delayMs: number): void {
    if (!this.running) return;
    this.timer = setTimeout(() => {
      this.tick();
      const elapsed = this.clock.now() - this.startedAt;
      const interval =
        elapsed < this.burstDurationMs
          ? this.burstIntervalMs
          : this.steadyIntervalMs;
      this.scheduleNext(interval);
    }, delayMs);
  }

  private tick(): void {
    const t0 = this.clock.now();
    this.pendingT0.set(t0, t0);
    this.transport.sendPing(t0);
  }

  /** Force a burst (e.g. after reconnect). */
  burst(): void {
    this.startedAt = this.clock.now();
    for (let i = 0; i < 5; i++) {
      setTimeout(() => {
        if (this.running) this.tick();
      }, i * this.burstIntervalMs);
    }
  }

  hostTimeNow(): number {
    return this.localToHost(this.clock.now());
  }

  hostToLocal(hostMs: number): number {
    return hostMs - this.estimator.getOffsetMs();
  }

  localToHost(localMs: number): number {
    return localMs + this.estimator.getOffsetMs();
  }

  quality() {
    return this.estimator.quality();
  }

  /** Test helper: inject a completed sample. */
  ingestSample(sample: NtpSample): void {
    this.estimator.push(sample);
  }
}
