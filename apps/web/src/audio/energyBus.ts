import { EnergySender, type EnergyMessage } from "./EnergySender";

/**
 * Where program audio meets the energy sender. Sources (tab capture, native capture, file
 * playback) call `feed*` unconditionally; it does nothing unless Energy-Reactive is running.
 */
let sender: EnergySender | null = null;
let live = false;

export const energyBus = {
  get active(): boolean {
    return sender !== null;
  },
  /** True while live capture (tab or native) supplies the program: the file tap must stay quiet. */
  get liveSource(): boolean {
    return live;
  },
  setLive(on: boolean): void {
    live = on;
  },
  start(send: (m: EnergyMessage) => void, sampleRate: number): void {
    if (sender) return;
    sender = new EnergySender(send, sampleRate);
  },
  stop(): void {
    sender?.stop();
    sender = null;
  },
  feed(samples: Float32Array, inputRate?: number): void {
    sender?.feed(samples, inputRate);
  },
  feedPeak(peak: number, durationMs: number): void {
    sender?.feedPeak(peak, durationMs);
  },
};
