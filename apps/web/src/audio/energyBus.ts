import { EnergySender, type EnergyMessage } from "./EnergySender";

/**
 * Where program audio meets the energy sender. Sources (tab capture, native capture, file
 * playback) call `feed*` unconditionally; it does nothing unless Energy-Reactive is running.
 */
let sender: EnergySender | null = null;

export const energyBus = {
  get active(): boolean {
    return sender !== null;
  },
  start(send: (m: EnergyMessage) => void, sampleRate: number): void {
    if (sender) return;
    sender = new EnergySender(send, sampleRate);
  },
  stop(): void {
    sender?.stop();
    sender = null;
  },
  feed(samples: Float32Array): void {
    sender?.feed(samples);
  },
  feedPeak(peak: number, durationMs: number): void {
    sender?.feedPeak(peak, durationMs);
  },
};
