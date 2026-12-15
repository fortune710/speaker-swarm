import { NativeModule, requireNativeModule } from "expo";

import type { AudioRouteInfo } from "./SwarmAudio.types";

declare class SwarmAudioModule extends NativeModule {
  /** Output latency reported for the current route, or null where the OS has no such API. */
  getOutputLatencyMs(): number | null;
  getRouteInfo(): AudioRouteInfo;
}

export default requireNativeModule<SwarmAudioModule>("SwarmAudio");
