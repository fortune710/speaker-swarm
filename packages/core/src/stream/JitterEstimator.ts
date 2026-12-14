export interface JitterEstimatorOptions {
  windowFrames?: number;
  marginMs?: number;
  minDelayMs?: number;
  maxDelayMs?: number;
  /** Calm period required before the recommendation may shrink. */
  shrinkAfterMs?: number;
  /** One shrink step of this size is taken per shrinkIntervalMs. */
  shrinkStepMs?: number;
  shrinkIntervalMs?: number;
}

/**
 * RFC 3550 jitter plus a playout-delay recommendation: p99 transit + margin,
 * clamped. Rises immediately, shrinks only after a calm period, one small
 * step at a time (so a transient spike never causes oscillation).
 */
export class JitterEstimator {
  private readonly o: Required<JitterEstimatorOptions>;
  private readonly window: number[] = [];
  private prev: number | null = null;
  private jitter = 0;
  private held: number | null = null;
  private lastHighAt = 0;
  private lastShrinkAt = 0;

  constructor(opts: JitterEstimatorOptions = {}) {
    this.o = {
      windowFrames: 500,
      marginMs: 40,
      minDelayMs: 150,
      maxDelayMs: 500,
      shrinkAfterMs: 10_000,
      shrinkStepMs: 20,
      shrinkIntervalMs: 1000,
      ...opts,
    };
  }

  /** @param transitMs arrival − capture (host time domain) */
  observe(transitMs: number, _nowMs: number): void {
    if (!Number.isFinite(transitMs)) return;
    if (this.prev !== null) {
      this.jitter += (Math.abs(transitMs - this.prev) - this.jitter) / 16;
    }
    this.prev = transitMs;
    this.window.push(transitMs);
    if (this.window.length > this.o.windowFrames) this.window.shift();
  }

  jitterMs(): number {
    return this.jitter;
  }

  p99TransitMs(): number {
    if (this.window.length === 0) return 0;
    const s = [...this.window].sort((a, b) => a - b);
    return s[Math.min(s.length - 1, Math.ceil(0.99 * s.length) - 1)]!;
  }

  recommendedDelayMs(nowMs: number): number {
    const { minDelayMs: lo, maxDelayMs: hi } = this.o;
    const target = Math.min(hi, Math.max(lo, this.p99TransitMs() + this.o.marginMs));
    if (this.held === null || target >= this.held) {
      this.held = target;
      this.lastHighAt = nowMs;
      this.lastShrinkAt = nowMs;
      return this.held;
    }
    if (
      nowMs - this.lastHighAt >= this.o.shrinkAfterMs &&
      nowMs - this.lastShrinkAt >= this.o.shrinkIntervalMs
    ) {
      this.held = Math.max(target, this.held - this.o.shrinkStepMs);
      this.lastShrinkAt = nowMs;
    }
    return this.held;
  }
}
