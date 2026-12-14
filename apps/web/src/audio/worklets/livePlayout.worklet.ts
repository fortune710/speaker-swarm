import {
  LiveJitterBuffer,
  LivePlayoutCore,
  Pcm16Decoder,
  decodeFramePacket,
} from "@swarm/core/stream";

/**
 * Thin AudioWorklet shell around LivePlayoutCore. The main thread posts raw
 * frame bytes (with their arrival host time) and a context→host clock mapping;
 * all timing logic lives in the tested core.
 */
declare const currentTime: number;
declare const sampleRate: number;
declare function registerProcessor(
  name: string,
  processorCtor: new () => AudioWorkletProcessor,
): void;
declare class AudioWorkletProcessor {
  readonly port: MessagePort;
  constructor();
}

type In =
  | { t: "frame"; bytes: ArrayBuffer; arrivalHostMs: number }
  | { t: "clock"; hostMsMinusContextMs: number }
  | { t: "delay"; ms: number }
  | { t: "output-offset"; ms: number }
  | { t: "reset" };

class LivePlayoutProcessor extends AudioWorkletProcessor {
  private buffer = new LiveJitterBuffer({ decoder: new Pcm16Decoder(960 * 2) });
  private core = new LivePlayoutCore(this.buffer, { outputSampleRate: sampleRate });
  private offsetMs: number | null = null;
  private lastStats = 0;

  constructor() {
    super();
    this.port.onmessage = (ev: MessageEvent<In>) => {
      const m = ev.data;
      if (m.t === "frame") {
        try {
          this.core.push(decodeFramePacket(new Uint8Array(m.bytes)), m.arrivalHostMs);
        } catch {
          // malformed frame: dropped
        }
      } else if (m.t === "clock") this.offsetMs = m.hostMsMinusContextMs;
      else if (m.t === "delay") this.buffer.setPlayoutDelay(m.ms, currentTime * 1000 + (this.offsetMs ?? 0));
      else if (m.t === "output-offset") this.buffer.setOutputOffsetMs(m.ms);
      else if (m.t === "reset") {
        this.buffer.reset();
        this.core.reset();
      }
    };
  }

  process(_inputs: Float32Array[][], outputs: Float32Array[][]): boolean {
    const out = outputs[0];
    if (!out || out.length === 0) return true;
    if (this.offsetMs === null) {
      for (const ch of out) ch.fill(0);
      return true;
    }
    const hostNow = currentTime * 1000 + this.offsetMs;
    this.core.render(out, hostNow);
    if (currentTime - this.lastStats > 1) {
      this.lastStats = currentTime;
      const s = this.buffer.stats();
      this.port.postMessage({
        t: "stats",
        state: this.buffer.state,
        recommendedDelayMs: this.buffer.recommendedDelayMs(hostNow),
        stats: s,
      });
    }
    return true;
  }
}

registerProcessor("live-playout", LivePlayoutProcessor);
