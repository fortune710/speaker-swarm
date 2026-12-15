import {
  MatchedFilter,
  pickFirstStrongPeak,
  confidenceFromPeak,
  toaFromPeak,
  coreSmoke,
  renderChirp,
  type ChirpSpec,
} from "@swarm/core";

/**
 * Minimal AudioWorkletProcessor: copies 128-frame quanta into a preallocated
 * ring buffer (zero GC in process), runs matched filter per slot window,
 * posts only scalar measurements.
 */

declare const sampleRate: number;
declare function registerProcessor(
  name: string,
  processorCtor: new () => AudioWorkletProcessor,
): void;
declare class AudioWorkletProcessor {
  readonly port: MessagePort;
  constructor();
}

interface Slot {
  startFrame: number;
  endFrame: number;
  emitterNodeId: string;
  rep: number;
  emitTimeSec: number;
  /** Best peak seen during the slot window (retained until endFrame). */
  bestPeakIndex?: number;
  bestPeakValue?: number;
  bestCorrOrigin?: number;
  bestConfidence?: number;
}

class ChirpDetectorProcessor extends AudioWorkletProcessor {
  private readonly ring: Float32Array;
  private writePos = 0;
  private absoluteFrame = 0;
  private filter: MatchedFilter | null = null;
  private slots: Slot[] = [];
  private readonly block = new Float32Array(128);
  private hopBuf: Float32Array | null = null;
  private hopFill = 0;
  private active = false;
  private lastHopOrigin = 0;

  constructor() {
    super();
    this.ring = new Float32Array(48000 * 8);
    this.port.onmessage = (ev: MessageEvent) => {
      const data = ev.data as {
        type: string;
        chirpSpec?: ChirpSpec;
        slots?: Slot[];
      };
      if (data.type === "configure" && data.chirpSpec) {
        const tpl = renderChirp(data.chirpSpec, sampleRate);
        this.filter = new MatchedFilter(tpl);
        this.hopBuf = new Float32Array(this.filter.getHop());
        this.hopFill = 0;
        this.port.postMessage({ type: "ready", smoke: coreSmoke() });
      }
      if (data.type === "slots" && data.slots) {
        this.slots = data.slots.map((s) => ({ ...s }));
        this.active = true;
      }
      if (data.type === "stop") {
        this.active = false;
        this.slots = [];
      }
    };
  }

  process(inputs: Float32Array[][]): boolean {
    const input = inputs[0]?.[0];
    if (!input) return true;

    const n = input.length;
    for (let i = 0; i < n; i++) {
      this.block[i] = input[i]!;
      this.ring[this.writePos] = input[i]!;
      this.writePos = (this.writePos + 1) % this.ring.length;
    }
    this.absoluteFrame += n;

    if (!this.active || !this.filter || !this.hopBuf) return true;

    for (let i = 0; i < n; i++) {
      this.hopBuf[this.hopFill++] = input[i]!;
      if (this.hopFill >= this.hopBuf.length) {
        // corr[0] aligns with the first new sample of this hop
        this.lastHopOrigin = this.absoluteFrame - this.hopBuf.length;
        const corr = this.filter.process(this.hopBuf);
        this.accumulate(corr, this.lastHopOrigin);
        this.hopFill = 0;
      }
    }

    this.finalizeSlots();
    return true;
  }

  private accumulate(corr: Float64Array, hopOrigin: number): void {
    if (this.slots.length === 0) return;
    const slot = this.slots[0]!;
    if (this.absoluteFrame < slot.startFrame) return;

    const peak = pickFirstStrongPeak(corr);
    if (!peak) return;
    const conf = confidenceFromPeak(corr, peak);
    const absVal = Math.abs(peak.value);
    if (slot.bestPeakValue === undefined || absVal > slot.bestPeakValue) {
      slot.bestPeakIndex = peak.refinedIndex;
      slot.bestPeakValue = absVal;
      slot.bestCorrOrigin = hopOrigin;
      slot.bestConfidence = conf.score;
    }
  }

  private finalizeSlots(): void {
    while (this.slots.length > 0) {
      const slot = this.slots[0]!;
      if (this.absoluteFrame < slot.endFrame) break;

      if (
        slot.bestPeakIndex === undefined ||
        slot.bestCorrOrigin === undefined ||
        (slot.bestConfidence ?? 0) < 0.35
      ) {
        this.port.postMessage({
          type: "measurement",
          emitterNodeId: slot.emitterNodeId,
          rep: slot.rep,
          confidence: slot.bestConfidence ?? 0,
          rejected: true,
        });
      } else {
        const peak = {
          index: Math.round(slot.bestPeakIndex),
          refinedIndex: slot.bestPeakIndex,
          value: slot.bestPeakValue ?? 0,
          noiseFloor: 1e-6,
        };
        const toa = toaFromPeak(peak, sampleRate, {
          currentFrame: slot.bestCorrOrigin,
          emitTimeSec: slot.emitTimeSec,
        });
        this.port.postMessage({
          type: "measurement",
          emitterNodeId: slot.emitterNodeId,
          rep: slot.rep,
          toaHostMs: toa.toaSec * 1000,
          tdoaMs: toa.tdoaSec * 1000,
          confidence: slot.bestConfidence,
          peakSample: slot.bestPeakIndex,
          // Relative loudness of the received chirp (for "Match volumes"); a scalar, never audio.
          levelDb: 20 * Math.log10(Math.max(1e-9, slot.bestPeakValue ?? 0)),
          rejected: false,
        });
      }
      this.slots.shift();
    }
  }
}

registerProcessor("chirp-detector", ChirpDetectorProcessor);
