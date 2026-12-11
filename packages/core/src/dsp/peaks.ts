export interface PeakResult {
  index: number;
  /** Sub-sample refined index */
  refinedIndex: number;
  value: number;
  noiseFloor: number;
}

function medianAbs(values: Float64Array, stride = 8): number {
  const samples: number[] = [];
  for (let i = 0; i < values.length; i += stride) {
    samples.push(Math.abs(values[i]!));
  }
  samples.sort((a, b) => a - b);
  const mid = Math.floor(samples.length / 2);
  return samples.length % 2 === 0
    ? (samples[mid - 1]! + samples[mid]!) / 2
    : samples[mid]!;
}

/**
 * First-strong-peak picker above adaptive MAD noise floor and a fraction of
 * the global peak (multipath: prefer first arrival, not global max alone).
 */
export function pickFirstStrongPeak(
  corr: Float64Array,
  opts: {
    kMad?: number;
    minIndex?: number;
    maxIndex?: number;
    /** Fraction of global |max| required (default 0.25) */
    minRel?: number;
  } = {},
): PeakResult | null {
  const kMad = opts.kMad ?? 6;
  const minRel = opts.minRel ?? 0.25;
  const minIndex = opts.minIndex ?? 0;
  const maxIndex = opts.maxIndex ?? corr.length - 1;
  if (maxIndex <= minIndex) return null;

  let globalMax = 0;
  for (let i = minIndex; i <= maxIndex; i++) {
    const v = Math.abs(corr[i]!);
    if (v > globalMax) globalMax = v;
  }
  if (globalMax < 1e-15) return null;

  const noiseFloor = Math.max(1e-12, medianAbs(corr) * 1.4826);
  const threshold = Math.max(noiseFloor * kMad, globalMax * minRel);

  let bestInWindow = -Infinity;
  let bestIdx = -1;
  let triggered = false;
  let windowEnd = -1;
  const window = 32;

  for (let i = minIndex + 1; i < maxIndex; i++) {
    const v = Math.abs(corr[i]!);
    // Local peak
    const isLocal =
      v >= Math.abs(corr[i - 1]!) && v >= Math.abs(corr[i + 1]!);
    if (!triggered && isLocal && v >= threshold) {
      triggered = true;
      windowEnd = Math.min(maxIndex, i + window);
      bestInWindow = v;
      bestIdx = i;
      continue;
    }
    if (triggered) {
      if (i <= windowEnd && v > bestInWindow) {
        bestInWindow = v;
        bestIdx = i;
      }
      if (i > windowEnd) break;
    }
  }

  if (bestIdx < 0) {
    // Fallback: global max (clean single-path)
    for (let i = minIndex; i <= maxIndex; i++) {
      if (Math.abs(corr[i]!) === globalMax) {
        bestIdx = i;
        break;
      }
    }
  }
  if (bestIdx < 0) return null;

  const refined = parabolicRefine(corr, bestIdx);
  return {
    index: bestIdx,
    refinedIndex: refined,
    value: corr[bestIdx]!,
    noiseFloor,
  };
}

/** Parabolic interpolation around peak index. */
export function parabolicRefine(corr: Float64Array, index: number): number {
  if (index <= 0 || index >= corr.length - 1) return index;
  const y0 = Math.abs(corr[index - 1]!);
  const y1 = Math.abs(corr[index]!);
  const y2 = Math.abs(corr[index + 1]!);
  const denom = 2 * (2 * y1 - y0 - y2);
  if (Math.abs(denom) < 1e-18) return index;
  const delta = (y0 - y2) / denom;
  return index + Math.max(-0.5, Math.min(0.5, delta));
}
