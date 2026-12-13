import SwarmAudioModule from "./src/SwarmAudioModule";

export type { AudioOutput, AudioRouteInfo } from "./src/SwarmAudio.types";

export const getOutputLatencyMs = (): number | null => SwarmAudioModule.getOutputLatencyMs();
export const getRouteInfo = () => SwarmAudioModule.getRouteInfo();

export const syncLocksNative = {
  acquireSyncLocks: (): void => SwarmAudioModule.acquireSyncLocks(),
  releaseSyncLocks: (): void => SwarmAudioModule.releaseSyncLocks(),
};

/** Android only. */
export const isIgnoringBatteryOptimizations = (): boolean =>
  SwarmAudioModule.isIgnoringBatteryOptimizations();
