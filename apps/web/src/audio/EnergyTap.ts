import { energyBus } from "./energyBus";

/**
 * Reads the program audio of a playing local file from an AnalyserNode and hands it to the energy
 * bus. Polls every ~20 ms; the analyser window is a little longer, so nothing is missed.
 */
export class EnergyTap {
  private timer: ReturnType<typeof setInterval> | null = null;
  private readonly buf: Float32Array<ArrayBuffer>;

  constructor(private readonly analyser: AnalyserNode) {
    this.buf = new Float32Array(analyser.fftSize);
  }

  start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => {
      if (!energyBus.active || energyBus.liveSource) return;
      this.analyser.getFloatTimeDomainData(this.buf);
      // Only the newest 20 ms are new since the last poll.
      const fresh = Math.min(this.buf.length, Math.round(this.analyser.context.sampleRate * 0.02));
      energyBus.feed(this.buf.subarray(this.buf.length - fresh));
    }, 20);
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }
}
