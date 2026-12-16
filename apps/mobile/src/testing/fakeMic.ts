import type { MicPort, MicStartResult } from "../calibration/types";

export interface FakeMic extends MicPort {
  running: boolean;
  startCalls: number;
  stopCalls: number;
  /** Test hook: deliver a block of samples whose first sample was captured at `firstSampleHostMs`. */
  emit(samples: Float32Array, firstSampleHostMs: number): void;
  failNextStart(error: unknown): void;
  setConstraintsHonored(v: boolean): void;
}

export function createFakeMic(sampleRate = 48_000): FakeMic {
  const listeners = new Set<(samples: Float32Array, hostMs: number) => void>();
  let failure: unknown = null;
  let honored = true;
  const mic: FakeMic = {
    running: false,
    startCalls: 0,
    stopCalls: 0,
    async start(): Promise<MicStartResult> {
      mic.startCalls++;
      if (failure) {
        const e = failure;
        failure = null;
        throw e;
      }
      mic.running = true;
      return { sampleRate, constraintsHonored: honored };
    },
    stop() {
      mic.stopCalls++;
      mic.running = false;
    },
    onChunk(listener) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    emit(samples, firstSampleHostMs) {
      if (!mic.running) return;
      for (const l of [...listeners]) l(samples, firstSampleHostMs);
    },
    failNextStart: (e) => void (failure = e),
    setConstraintsHonored: (v) => void (honored = v),
  };
  return mic;
}
