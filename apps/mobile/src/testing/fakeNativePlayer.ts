import type {
  NativePlayerApi,
  NativePlayerStatus,
} from "../../modules/swarm-audio/src/SwarmAudio.types";

export interface FakeNativePlayer extends NativePlayerApi {
  calls: { method: string; args: unknown[] }[];
  /** Test hook: deliver a status as the native engine would. */
  emitStatus(overrides?: Partial<NativePlayerStatus>): void;
  setLatencyMs(ms: number | null): void;
  setUnderruns(n: number): void;
  failNext(method: string, error: Error): void;
}

/** In-memory native player: same call surface as the Swift/Kotlin engines. */
export function createFakeNativePlayer(): FakeNativePlayer {
  const calls: FakeNativePlayer["calls"] = [];
  const listeners = new Set<(s: NativePlayerStatus) => void>();
  let failure: { method: string; error: Error } | null = null;
  let playing = false;
  let loaded = false;
  let positionMs = 0;
  let durationMs = 60_000;
  let latencyMs: number | null = 0;
  let underruns = 0;

  const status = (o: Partial<NativePlayerStatus> = {}): NativePlayerStatus => ({
    playing,
    isLoaded: loaded,
    isBuffering: false,
    positionMs,
    durationMs,
    didJustFinish: false,
    underruns,
    ...o,
  });
  const emit = (o?: Partial<NativePlayerStatus>) => {
    const s = status(o);
    for (const l of [...listeners]) l(s);
  };
  const record = (method: string, ...args: unknown[]) => {
    calls.push({ method, args });
    if (failure?.method === method) {
      const { error } = failure;
      failure = null;
      throw error;
    }
  };

  return {
    calls,
    emitStatus: emit,
    setLatencyMs: (ms) => void (latencyMs = ms),
    setUnderruns: (n) => void (underruns = n),
    failNext: (method, error) => void (failure = { method, error }),

    async load(url, options) {
      record("load", url, options);
      loaded = true;
      positionMs = 0;
      emit();
    },
    play() {
      record("play");
      playing = true;
      emit();
    },
    pause() {
      record("pause");
      playing = false;
      emit();
    },
    async seekToMs(ms) {
      record("seekToMs", ms);
      positionMs = ms;
      emit();
    },
    setRate(rate) {
      record("setRate", rate);
    },
    getPositionMs: () => positionMs,
    getDurationMs: () => durationMs,
    getOutputLatencyMs: () => latencyMs,
    getUnderrunCount: () => underruns,
    pushPcm(bytes, hostTimeMs) {
      record("pushPcm", bytes.byteLength, hostTimeMs);
    },
    dispose() {
      record("dispose");
      playing = false;
      loaded = false;
      durationMs = 0;
    },
    onStatus(listener) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
  };
}
