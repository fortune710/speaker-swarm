import type { MicPort, MicStartResult } from "./types";

/** What the native module exposes for the raw mic. Chunks may arrive as number arrays. */
export interface NativeMicApi {
  start(): Promise<MicStartResult>;
  stop(): void;
  onChunk(
    listener: (chunk: { samples: ArrayLike<number>; hostTimeMs: number }) => void,
  ): () => void;
}

export interface NativeMicOptions {
  api: NativeMicApi;
  /** Resolves true when the user granted microphone access (asks if undetermined). */
  requestPermission: () => Promise<boolean>;
  /** Maps the native audio clock to the room's host clock. */
  nativeToHostMs: (nativeMs: number) => number;
}

/** Adapts the native raw-mic module to the `MicPort` calibration uses. */
export function createNativeMic(o: NativeMicOptions): MicPort {
  const listeners = new Set<(samples: Float32Array, hostMs: number) => void>();
  let off: (() => void) | null = null;

  const release = () => {
    off?.();
    off = null;
  };

  return {
    async start() {
      if (!(await o.requestPermission())) throw Object.assign(new Error("Microphone denied"), { code: "denied" });
      // Subscribe before starting so the first chunk is never missed.
      off = o.api.onChunk((chunk) => {
        const samples = chunk.samples instanceof Float32Array ? chunk.samples : Float32Array.from(chunk.samples);
        const hostMs = o.nativeToHostMs(chunk.hostTimeMs);
        for (const l of [...listeners]) l(samples, hostMs);
      });
      try {
        return await o.api.start();
      } catch (e) {
        release();
        o.api.stop();
        throw e;
      }
    },
    stop() {
      release();
      o.api.stop();
    },
    onChunk(listener) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
  };
}
