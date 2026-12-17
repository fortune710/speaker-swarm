import SwarmAudioModule from "./src/SwarmAudioModule";

import type { SwarmAudioEventName, SwarmAudioEvents } from "./src/SwarmAudio.types";

export type {
  AudioOutput,
  AudioRouteInfo,
  CaptureFrame,
  EngineError,
  MicChunk,
  NowPlaying,
  SwarmAudioApi,
  SwarmAudioEventName,
  SwarmAudioEvents,
} from "./src/SwarmAudio.types";

/** Subscribe to a native event; returns an unsubscribe function. */
export const onSwarmAudio = <K extends SwarmAudioEventName>(
  event: K,
  listener: (payload: SwarmAudioEvents[K]) => void,
): (() => void) => {
  // TS cannot correlate the generic event name with its handler type through the module's
  // event map, so this is the one cast; callers stay fully typed.
  const subscription = SwarmAudioModule.addListener(event, listener as never);
  return () => subscription.remove();
};

export const getOutputLatencyMs = (): number | null => SwarmAudioModule.getOutputLatencyMs();
export const getRouteInfo = () => SwarmAudioModule.getRouteInfo();

export const syncLocksNative = {
  acquireSyncLocks: (): void => SwarmAudioModule.acquireSyncLocks(),
  releaseSyncLocks: (): void => SwarmAudioModule.releaseSyncLocks(),
};

/** Android only. */
export const isIgnoringBatteryOptimizations = (): boolean =>
  SwarmAudioModule.isIgnoringBatteryOptimizations();
