import SwarmAudioModule from "./src/SwarmAudioModule";

export type { AudioOutput, AudioRouteInfo } from "./src/SwarmAudio.types";

export const getOutputLatencyMs = (): number | null => SwarmAudioModule.getOutputLatencyMs();
export const getRouteInfo = () => SwarmAudioModule.getRouteInfo();
