import type { PeakResult } from "./peaks";

export interface ConfidenceResult {
  score: number;
  peakToSidelobe: number;
  peakToNoise: number;
  accepted: boolean;
}

/**
 * Confidence in [0,1] from peak-to-sidelobe and peak-to-noise ratios.
 */
export function confidenceFromPeak(
  corr: Float64Array,
  peak: PeakResult,
  opts: { rejectBelow?: number; sidelobeExclude?: number } = {},
): ConfidenceResult {
  const rejectBelow = opts.rejectBelow ?? 0.35;
  const exclude = opts.sidelobeExclude ?? 32;
  const peakAbs = Math.abs(peak.value);

  let sidelobe = 0;
  for (let i = 0; i < corr.length; i++) {
    if (Math.abs(i - peak.index) <= exclude) continue;
    const v = Math.abs(corr[i]!);
    if (v > sidelobe) sidelobe = v;
  }

  const peakToSidelobe = sidelobe > 0 ? peakAbs / sidelobe : 20;
  const peakToNoise = peakAbs / Math.max(peak.noiseFloor, 1e-12);

  // Map ratios into 0–1 with soft saturating curves
  const ps = 1 - Math.exp(-Math.max(0, peakToSidelobe - 1) / 3);
  const pn = 1 - Math.exp(-Math.max(0, peakToNoise / 6));
  const score = Math.max(0, Math.min(1, 0.55 * ps + 0.45 * pn));

  return {
    score,
    peakToSidelobe,
    peakToNoise,
    accepted: score >= rejectBelow,
  };
}
