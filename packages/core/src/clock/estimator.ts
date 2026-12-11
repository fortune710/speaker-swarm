import { computeNtp, type NtpSample } from "./ntp";

export interface ClockSample {
  offsetMs: number;
  rttMs: number;
  localMs: number;
}

export interface EstimatorConfig {
  windowSize: number;
  madScale: number;
}

const DEFAULT_CONFIG: EstimatorConfig = {
  windowSize: 24,
  madScale: 3,
};

function median(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 0) {
    return (sorted[mid - 1]! + sorted[mid]!) / 2;
  }
  return sorted[mid]!;
}

function mad(values: number[], med: number): number {
  const deviations = values.map((v) => Math.abs(v - med));
  return median(deviations);
}

/**
 * Sliding-window estimator with min-RTT preference, MAD outlier rejection,
 * median offset, and least-squares ppm drift.
 */
export class ClockEstimator {
  private readonly samples: ClockSample[] = [];
  private readonly config: EstimatorConfig;
  private offsetMs = 0;
  private driftPpm = 0;
  private lastLocalMs = 0;

  constructor(config: Partial<EstimatorConfig> = {}) {
    this.config = { ...DEFAULT_CONFIG, ...config };
  }

  push(sample: NtpSample): ClockSample {
    const { offsetMs, rttMs } = computeNtp(sample);
    const entry: ClockSample = {
      offsetMs,
      rttMs,
      localMs: sample.t3,
    };
    this.samples.push(entry);
    while (this.samples.length > this.config.windowSize) {
      this.samples.shift();
    }
    this.recompute();
    return entry;
  }

  private recompute(): void {
    if (this.samples.length === 0) return;

    const rtts = this.samples.map((s) => s.rttMs);
    const minRtt = Math.min(...rtts);
    const rttMed = median(rtts);
    const rttMad = mad(rtts, rttMed) || 1e-6;

    // Prefer samples near min RTT; reject MAD outliers on RTT
    const filtered = this.samples.filter((s) => {
      const nearMin = s.rttMs <= minRtt * 1.5 + 1;
      const notOutlier =
        Math.abs(s.rttMs - rttMed) <= this.config.madScale * rttMad;
      return nearMin || notOutlier;
    });

    const use = filtered.length > 0 ? filtered : this.samples;
    const offsets = use.map((s) => s.offsetMs);
    this.offsetMs = median(offsets);

    // Least-squares drift (ppm) of offset vs local time
    if (use.length >= 4) {
      const xs = use.map((s) => s.localMs);
      const ys = use.map((s) => s.offsetMs);
      const xMean = xs.reduce((a, b) => a + b, 0) / xs.length;
      const yMean = ys.reduce((a, b) => a + b, 0) / ys.length;
      let num = 0;
      let den = 0;
      for (let i = 0; i < xs.length; i++) {
        const dx = xs[i]! - xMean;
        num += dx * (ys[i]! - yMean);
        den += dx * dx;
      }
      if (den > 0) {
        // slope is ms/ms → ppm = slope * 1e6
        this.driftPpm = (num / den) * 1e6;
      }
    }

    this.lastLocalMs = use[use.length - 1]!.localMs;
  }

  getOffsetMs(): number {
    return this.offsetMs;
  }

  getDriftPpm(): number {
    return this.driftPpm;
  }

  sampleCount(): number {
    return this.samples.length;
  }

  quality(): { offsetMs: number; driftPpm: number; samples: number; medianRttMs: number } {
    const rtts = this.samples.map((s) => s.rttMs);
    return {
      offsetMs: this.offsetMs,
      driftPpm: this.driftPpm,
      samples: this.samples.length,
      medianRttMs: median(rtts),
    };
  }

  reset(): void {
    this.samples.length = 0;
    this.offsetMs = 0;
    this.driftPpm = 0;
  }
}
