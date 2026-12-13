export interface AudioOutput {
  /** Human-readable device name, e.g. "Speaker" or "JBL Flip 6". */
  name: string;
  /** iOS: AVAudioSession port type. Android: AudioDeviceInfo type id. */
  type: string;
}

export interface AudioRouteInfo {
  platform: "ios" | "android";
  outputs: AudioOutput[];
}
