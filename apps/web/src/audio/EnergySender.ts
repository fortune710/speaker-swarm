import { EnergyAnalyzer } from "@swarm/core";

export type EnergyMessage = {
  type: "audio.energy";
  level: number;
  beatCount: number;
  beat: boolean;
};

/** The room only needs a reading about this often; more would just be traffic. */
const SEND_EVERY_MS = 60;

/**
 * Turns the host's program audio into a small stream of numbers for Energy-Reactive Surround.
 * Audio goes in, `audio.energy` messages (level and beat count, nothing else) come out, about 15
 * a second. The audio itself is never sent or stored.
 */
export class EnergySender {
  private readonly analyzer: EnergyAnalyzer;
  private lastSentAt = Number.NEGATIVE_INFINITY;
  private beatPending = false;

  constructor(
    private readonly send: (m: EnergyMessage) => void,
    private readonly sampleRate: number,
    private readonly now: () => number = () => performance.now(),
  ) {
    this.analyzer = new EnergyAnalyzer(sampleRate);
  }

  /** Feed program audio (mono or the first channel). */
  feed(samples: Float32Array, inputRate?: number): void {
    // The analyser counts time in samples at its own rate; bring other-rate input to it.
    const r = this.analyzer.push(
      inputRate && inputRate !== this.sampleRate ? resample(samples, inputRate, this.sampleRate) : samples,
    );
    if (r.beat) this.beatPending = true;
    const t = this.now();
    if (t - this.lastSentAt < SEND_EVERY_MS) return;
    this.lastSentAt = t;
    const beat = this.beatPending;
    this.beatPending = false;
    this.emit(r.level, r.beatCount, beat);
  }

  /** For sources that only report a loudness (native capture): treated as a short steady tone. */
  feedPeak(peak: number, durationMs: number): void {
    const n = Math.max(1, Math.round((this.sampleRate * durationMs) / 1000));
    this.feed(new Float32Array(n).fill(Math.min(1, Math.max(0, peak))));
  }

  /** Tell the room the music has stopped so the emphasis settles. */
  stop(): void {
    this.beatPending = false;
    this.emit(0, this.analyzer.beatCount, false);
  }

  private emit(level: number, beatCount: number, beat: boolean): void {
    try {
      this.send({ type: "audio.energy", level, beatCount, beat });
    } catch {
      // The room connection may be down; the audio path must never see that.
    }
  }
}

/** Nearest-sample rate conversion: enough for loudness and beats, which never look at fine detail. */
function resample(x: Float32Array, from: number, to: number): Float32Array {
  const n = Math.max(1, Math.round((x.length * to) / from));
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) out[i] = x[Math.min(x.length - 1, Math.floor((i * from) / to))]!;
  return out;
}
