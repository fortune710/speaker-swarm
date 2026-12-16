/**
 * Cheap loudness and beat tracking for Energy-Reactive Surround.
 *
 * It reads the audio in 10 ms hops, so it costs a handful of multiplications per sample (no FFT)
 * and can run next to playback without disturbing it. It only ever produces numbers: the level
 * (0 to 1) and a running count of beats. Nothing about the sound itself leaves the host.
 */
export interface EnergyReading {
  /** Smoothed loudness, 0 (silence) to 1 (very loud). */
  level: number;
  /** True when at least one beat landed in the audio just pushed. */
  beat: boolean;
  /** Beats since the analyzer started; never goes down. */
  beatCount: number;
}

const HOP_MS = 10;
/** Loudness window the beat detector compares against. */
const HISTORY_HOPS = 100;
/** A beat needs to be this many times louder than the recent average. */
const ONSET_RATIO = 1.5;
/** ...and above this absolute loudness, so room noise is never a beat. */
const ONSET_FLOOR = 0.02;
/** Minimum gap between beats (300 bpm ceiling). */
const REFRACTORY_HOPS = 20;
/** Bottom of the level scale in dBFS; quieter than this reads as 0. */
const FLOOR_DB = -50;
/** Per-hop smoothing: quick to rise, slower to fall. */
const ATTACK = 0.5;
const RELEASE = 0.03;

export class EnergyAnalyzer {
  private readonly hop: number;
  private acc = 0;
  private filled = 0;
  private readonly history = new Float32Array(HISTORY_HOPS);
  private histPos = 0;
  private histSum = 0;
  private histLen = 0;
  private prevRms = 0;
  private sinceBeat = REFRACTORY_HOPS;
  private smooth = 0;
  private beats = 0;

  constructor(sampleRate: number) {
    this.hop = Math.max(1, Math.round((sampleRate * HOP_MS) / 1000));
  }

  get beatCount(): number {
    return this.beats;
  }

  get level(): number {
    return this.smooth;
  }

  /** Feed any number of samples; returns the state after them. */
  push(samples: Float32Array): EnergyReading {
    let beat = false;
    for (let i = 0; i < samples.length; i++) {
      const s = samples[i]!;
      this.acc += s * s;
      if (++this.filled === this.hop) {
        if (this.endHop(Math.sqrt(this.acc / this.hop))) beat = true;
        this.acc = 0;
        this.filled = 0;
      }
    }
    return { level: this.smooth, beat, beatCount: this.beats };
  }

  private endHop(rms: number): boolean {
    // Level: dB scale, so quiet passages still read as something and loud ones saturate.
    const db = 20 * Math.log10(rms + 1e-9);
    const target = Math.min(1, Math.max(0, (db - FLOOR_DB) / -FLOOR_DB));
    this.smooth += (target - this.smooth) * (target > this.smooth ? ATTACK : RELEASE);
    if (this.smooth < 1e-4) this.smooth = 0;

    // Beat: a sudden rise well above the recent average.
    const mean = this.histLen > 0 ? this.histSum / this.histLen : 0;
    this.sinceBeat++;
    const onset =
      rms > ONSET_FLOOR &&
      rms > mean * ONSET_RATIO &&
      rms > this.prevRms * 1.1 &&
      this.sinceBeat >= REFRACTORY_HOPS;
    if (onset) {
      this.beats++;
      this.sinceBeat = 0;
    }
    this.prevRms = rms;

    const old = this.history[this.histPos]!;
    this.history[this.histPos] = rms;
    this.histPos = (this.histPos + 1) % HISTORY_HOPS;
    this.histSum += rms - (this.histLen === HISTORY_HOPS ? old : 0);
    if (this.histLen < HISTORY_HOPS) this.histLen++;
    return onset;
  }
}
