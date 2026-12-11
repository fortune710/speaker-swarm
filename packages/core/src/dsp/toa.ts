import type { PeakResult } from "./peaks";

export interface ToAResult {
  /** Time of arrival in seconds from capture start */
  toaSec: number;
  /** Time of arrival in samples (sub-sample) */
  toaSamples: number;
  /** TDoA vs scheduled emit time (seconds) */
  tdoaSec: number;
}

/**
 * Convert peak sample index to ToA/TDoA given capture frame metadata.
 */
export function toaFromPeak(
  peak: PeakResult,
  sampleRate: number,
  opts: {
    /** Absolute sample index of corr[0] in the capture stream */
    currentFrame: number;
    /** Scheduled emit time relative to capture start (seconds) */
    emitTimeSec: number;
  },
): ToAResult {
  const toaSamples = opts.currentFrame + peak.refinedIndex;
  const toaSec = toaSamples / sampleRate;
  return {
    toaSec,
    toaSamples,
    tdoaSec: toaSec - opts.emitTimeSec,
  };
}
