import { EnergySender, type EnergyMessage } from "./EnergySender";

/**
 * Where program audio meets the energy sender. Sources (tab capture, native capture, file
 * playback) call `feed*` unconditionally; it does nothing unless Energy-Reactive is running.
 */
let sender: EnergySender | null = null;
const liveOwners = new Set<object>();

export const energyBus = {
  get active(): boolean {
    return sender !== null;
  },
  /** True while live capture (tab or native) supplies the program: the file tap must stay quiet. */
  get liveSource(): boolean {
    return liveOwners.size > 0;
  },
  /** Each live source sets its own flag, so a retired session cannot clear a newer one's. */
  /** Tests: forget every live source. */
  clearLive(): void {
    liveOwners.clear();
  },
  setLive(owner: object, on: boolean): void {
    if (on) liveOwners.add(owner);
    else liveOwners.delete(owner);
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
