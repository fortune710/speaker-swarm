export interface JitterEstimatorOptions {
  windowFrames?: number;
  marginMs?: number;
  minDelayMs?: number;
  maxDelayMs?: number;
  /** Calm period required before the recommendation may shrink. */
  shrinkAfterMs?: number;
  shrinkStepMs?: number;
}

/** RFC 3550 jitter plus a p99-transit playout-delay recommendation with hysteresis. */
export class JitterEstimator {
  constructor(_opts: JitterEstimatorOptions = {}) {}
  /** @param transitMs arrival − capture (host time domain) */
  observe(_transitMs: number, _nowMs: number): void {
    throw new Error("not implemented");
  }
  jitterMs(): number {
    throw new Error("not implemented");
  }
  p99TransitMs(): number {
    throw new Error("not implemented");
  }
  recommendedDelayMs(_nowMs: number): number {
    throw new Error("not implemented");
  }
}
