import { getOutputLatencyMs, nativePlayer } from "../../modules/swarm-audio";
import { ExpoAudioBackend } from "./ExpoAudioBackend";
import { NativeBackend } from "./NativeBackend";
import type { PlayerBackendClass } from "./PlayerBackend";
import { PlayerPort } from "./PlayerPort";

export type PlayerBackendKind = "expo-audio" | "custom" | "fallback";

export interface CreatePlayerPortOptions {
  /** Backend class to construct. Swapping engines = passing a different class. */
  backend?: PlayerBackendClass;
  /** Used when `backend` throws during construction (e.g. native engine init failed). */
  fallback?: PlayerBackendClass;
  onFallback?: (error: Error) => void;
  /** Prefer the low-latency native engine, falling back to expo-audio if it cannot start. */
  native?: boolean;
}

/** The app's default engine: expo-audio plus native output-latency reporting. */
class DefaultBackend extends ExpoAudioBackend {
  constructor() {
    super({ latencyProvider: getOutputLatencyMs });
  }
}

/** The low-latency engine. Throws when this binary has no native player (older dev client). */
class DefaultNativeBackend extends NativeBackend {
  constructor() {
    if (!nativePlayer) throw new Error("native player is not available in this build");
    super({ native: nativePlayer });
  }
}

export function createPlayerPort(options: CreatePlayerPortOptions = {}): {
  port: PlayerPort;
  backendKind: PlayerBackendKind;
} {
  const { onFallback } = options;
  const backend = options.backend ?? (options.native ? DefaultNativeBackend : undefined);
  const fallback = options.fallback ?? (options.native ? DefaultBackend : undefined);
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
