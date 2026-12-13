import { getOutputLatencyMs } from "../../modules/swarm-audio";
import { ExpoAudioBackend } from "./ExpoAudioBackend";
import type { PlayerBackendClass } from "./PlayerBackend";
import { PlayerPort } from "./PlayerPort";

export type PlayerBackendKind = "expo-audio" | "custom" | "fallback";

export interface CreatePlayerPortOptions {
  /** Backend class to construct. Swapping engines = passing a different class. */
  backend?: PlayerBackendClass;
  /** Used when `backend` throws during construction (e.g. native engine init failed). */
  fallback?: PlayerBackendClass;
  onFallback?: (error: Error) => void;
}

/** The app's default engine: expo-audio plus native output-latency reporting. */
class DefaultBackend extends ExpoAudioBackend {
  constructor() {
    super({ latencyProvider: getOutputLatencyMs });
  }
}

export function createPlayerPort(options: CreatePlayerPortOptions = {}): {
  port: PlayerPort;
  backendKind: PlayerBackendKind;
} {
  const { backend, fallback, onFallback } = options;
  if (!backend) {
    return { port: new PlayerPort(new DefaultBackend()), backendKind: "expo-audio" };
  }
  try {
    return { port: new PlayerPort(new backend()), backendKind: "custom" };
  } catch (e) {
    if (!fallback) throw e;
    onFallback?.(e instanceof Error ? e : new Error(String(e)));
    return { port: new PlayerPort(new fallback()), backendKind: "fallback" };
  }
}
