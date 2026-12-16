import type {
  AudioRouteInfo,
  SwarmAudioApi,
  SwarmAudioEventName,
  SwarmAudioEvents,
} from "../../modules/swarm-audio/src/SwarmAudio.types";

type Listener<K extends SwarmAudioEventName> = (payload: SwarmAudioEvents[K]) => void;

export interface FakeSwarmAudio extends SwarmAudioApi {
  /** Subscribe to a native event; returns an unsubscribe function. */
  on<K extends SwarmAudioEventName>(event: K, listener: Listener<K>): () => void;
  /** Test hook: deliver an event as the native side would. */
  emit<K extends SwarmAudioEventName>(event: K, payload: SwarmAudioEvents[K]): void;
  setRoute(route: AudioRouteInfo): void;
  setOutputLatencyMs(ms: number | null): void;
  /** Names of the sync-lock calls made, in order. */
  calls: string[];
}

/**
 * In-memory stand-in for the `swarm-audio` native module so every TS test runs with no
 * device. Mirrors the real module's call surface and its typed event stream.
 */
export function createFakeSwarmAudio(): FakeSwarmAudio {
  const listeners = new Map<SwarmAudioEventName, Set<(payload: never) => void>>();
  let route: AudioRouteInfo = {
    platform: "android",
    outputs: [{ name: "Speaker", type: "2" }],
  };
  let latencyMs: number | null = null;
  const ignoringBattery = false;
  const calls: string[] = [];

  return {
    calls,
    getOutputLatencyMs: () => latencyMs,
    getRouteInfo: () => route,
    acquireSyncLocks: () => void calls.push("acquireSyncLocks"),
    releaseSyncLocks: () => void calls.push("releaseSyncLocks"),
    isIgnoringBatteryOptimizations: () => ignoringBattery,

    on(event, listener) {
      const set = listeners.get(event) ?? new Set();
      set.add(listener as (payload: never) => void);
      listeners.set(event, set);
      return () => void set.delete(listener as (payload: never) => void);
    },

    emit(event, payload) {
      for (const l of [...(listeners.get(event) ?? [])]) {
        try {
          (l as Listener<typeof event>)(payload);
        } catch {
          // A bad subscriber must not break the native side or other subscribers.
        }
      }
    },

    setRoute(next) {
      route = next;
    },
    setOutputLatencyMs(ms) {
      latencyMs = ms;
    },
  };
}
