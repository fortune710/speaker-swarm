import { NativeModule, requireNativeModule } from "expo";

import type { AudioRouteInfo, SwarmAudioEvents } from "./SwarmAudio.types";

/** `addListener` payload typing: each event name maps to a one-argument handler. */
type SwarmAudioNativeEvents = {
  [K in keyof SwarmAudioEvents]: (payload: SwarmAudioEvents[K]) => void;
};

declare class SwarmAudioModule extends NativeModule<SwarmAudioNativeEvents> {
  /** Output latency reported for the current route, or null where the OS has no such API. */
  getOutputLatencyMs(): number | null;
  getRouteInfo(): AudioRouteInfo;
  /** Android only: hold a partial wake lock and a Wi-Fi lock. Idempotent. */
  acquireSyncLocks(): void;
  /** Android only: whether the app is exempt from battery optimization. */
  isIgnoringBatteryOptimizations(): boolean;
  /** Android only: release the locks taken by `acquireSyncLocks`. */
  releaseSyncLocks(): void;
}

export default requireNativeModule<SwarmAudioModule>("SwarmAudio");
