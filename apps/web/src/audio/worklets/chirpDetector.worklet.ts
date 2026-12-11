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
}

class ChirpDetectorProcessor extends AudioWorkletProcessor {
  private readonly ring: Float32Array;
  private writePos = 0;
  private absoluteFrame = 0;
  private filter: MatchedFilter | null = null;
  private templateLen = 0;
  private slots: Slot[] = [];
  private readonly block = new Float32Array(128);
  private hopBuf: Float32Array | null = null;
  private hopFill = 0;
  private active = false;

  constructor() {
    super();
    // ~8 s ring at 48 kHz
    this.ring = new Float32Array(48000 * 8);
    this.port.onmessage = (ev: MessageEvent) => {
      const data = ev.data as {
        type: string;
        chirpSpec?: ChirpSpec;
        slots?: Slot[];
      };
      if (data.type === "configure" && data.chirpSpec) {
        const tpl = renderChirp(data.chirpSpec, sampleRate);
        this.templateLen = tpl.length;
        this.filter = new MatchedFilter(tpl);
        this.hopBuf = new Float32Array(this.filter.getHop());
        this.hopFill = 0;
        this.port.postMessage({ type: "ready", smoke: coreSmoke() });
      }
      if (data.type === "slots" && data.slots) {
        this.slots = data.slots;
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

    // Copy 128-frame quantum into ring — no allocations
    const n = input.length;
    for (let i = 0; i < n; i++) {
      this.block[i] = input[i]!;
      this.ring[this.writePos] = input[i]!;
      this.writePos = (this.writePos + 1) % this.ring.length;
    }
    this.absoluteFrame += n;

    if (!this.active || !this.filter || !this.hopBuf) return true;

    // Feed hop buffer
    for (let i = 0; i < n; i++) {
      this.hopBuf[this.hopFill++] = input[i]!;
      if (this.hopFill >= this.hopBuf.length) {
        const corr = this.filter.process(this.hopBuf);
        this.maybeDetect(corr);
        this.hopFill = 0;
      }
    }

    return true;
  }

  private maybeDetect(corr: Float64Array): void {
    if (this.slots.length === 0) return;
    const slot = this.slots[0]!;
    const frameNow = this.absoluteFrame;
    if (frameNow < slot.endFrame) return;

    const peak = pickFirstStrongPeak(corr);
    if (!peak) {
      this.port.postMessage({
        type: "measurement",
        emitterNodeId: slot.emitterNodeId,
        rep: slot.rep,
        confidence: 0,
        rejected: true,
      });
      this.slots.shift();
      return;
    }

    const conf = confidenceFromPeak(corr, peak);
    const toa = toaFromPeak(peak, sampleRate, {
      currentFrame: frameNow - corr.length - this.templateLen,
      emitTimeSec: slot.emitTimeSec,
    });

    this.port.postMessage({
      type: "measurement",
      emitterNodeId: slot.emitterNodeId,
      rep: slot.rep,
      toaHostMs: toa.toaSec * 1000,
      tdoaMs: toa.tdoaSec * 1000,
      confidence: conf.score,
      peakSample: peak.refinedIndex,
      rejected: !conf.accepted,
    });
    this.slots.shift();
  }
}

registerProcessor("chirp-detector", ChirpDetectorProcessor);
