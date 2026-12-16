import {
  type ChirpSpec,
  confidenceFromPeak,
  MatchedFilter,
  pickFirstStrongPeak,
  renderChirp,
} from "@swarm/core";

import type { ChirpMeasurement } from "./types";

export interface DetectorSlot {
  emitterNodeId: string;
  rep: number;
  /** Host time the emitter starts its chirp. */
  hostTimeMs: number;
}

export interface ChirpDetectorOptions {
  sampleRate: number;
  chirpSpec: ChirpSpec;
  slots: DetectorSlot[];
  /** Length of a slot window after its start (chirp + guard). */
  slotMs?: number;
  /** Capture kept before the slot start so an early arrival is not clipped. */
  preRollMs?: number;
}

/** Matches the web detector: below this confidence a slot is rejected, not guessed. */
const MIN_CONFIDENCE = 0.35;

interface Pending {
  slot: DetectorSlot;
  startMs: number;
  endMs: number;
  buf: Float32Array | null;
}

/**
 * Finds when each emitter's chirp arrived. Holds samples only for the slot windows that are
 * open, finalises a window as soon as the capture passes its end, and returns scalars only.
 */
export class ChirpDetector {
  private readonly sr: number;
  private readonly filter: MatchedFilter;
  private pending: Pending[];
  private readonly windowLen: number;

  constructor(opts: ChirpDetectorOptions) {
    this.sr = opts.sampleRate;
    this.filter = new MatchedFilter(renderChirp(opts.chirpSpec, opts.sampleRate));
    const slotMs = opts.slotMs ?? 450;
    const pre = opts.preRollMs ?? 20;
    this.pending = [...opts.slots]
      .sort((a, b) => a.hostTimeMs - b.hostTimeMs)
      .map((slot) => ({ slot, startMs: slot.hostTimeMs - pre, endMs: slot.hostTimeMs + slotMs, buf: null }));
    this.windowLen = Math.round(((slotMs + pre) / 1000) * this.sr);
  }

  /** Samples currently held (open slot windows only). */
  bufferedSamples(): number {
    return this.pending.reduce((n, p) => n + (p.buf?.length ?? 0), 0);
  }

  push(samples: Float32Array, firstSampleHostMs: number): ChirpMeasurement[] {
    const endHostMs = firstSampleHostMs + (samples.length / this.sr) * 1000;
    const out: ChirpMeasurement[] = [];
    for (const p of this.pending) {
      if (p.startMs >= endHostMs) break; // later slots have not started yet
      if (firstSampleHostMs >= p.endMs) continue;
      p.buf ??= new Float32Array(this.windowLen);
      const from = Math.round(((firstSampleHostMs - p.startMs) / 1000) * this.sr);
      for (let i = 0; i < samples.length; i++) {
        const j = from + i;
        if (j >= 0 && j < p.buf.length) p.buf[j] = samples[i]!;
      }
    }
    while (this.pending.length > 0 && this.pending[0]!.endMs <= endHostMs) {
      const m = this.finalize(this.pending.shift()!);
      if (m) out.push(m);
    }
    return out;
  }

  /** Finalise every slot still open (the capture is over). */
  flush(): ChirpMeasurement[] {
    const out: ChirpMeasurement[] = [];
    for (const p of this.pending.splice(0)) {
      const m = this.finalize(p);
      if (m) out.push(m);
    }
    return out;
  }

  private finalize(p: Pending): ChirpMeasurement | null {
    if (!p.buf) return null;
    const corr = this.filter.correlateFull(p.buf);
    p.buf = null;
    const peak = pickFirstStrongPeak(corr);
    if (!peak) return null;
    const conf = confidenceFromPeak(corr, peak);
    if (conf.score < MIN_CONFIDENCE) return null;
    const toaHostMs = p.startMs + (peak.refinedIndex / this.sr) * 1000;
    return {
      emitterNodeId: p.slot.emitterNodeId,
      rep: p.slot.rep,
      toaHostMs,
      tdoaMs: toaHostMs - p.slot.hostTimeMs,
      confidence: conf.score,
      peakSample: peak.refinedIndex,
      levelDb: 20 * Math.log10(Math.max(1e-9, Math.abs(peak.value))),
    };
  }
}
