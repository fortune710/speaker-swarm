// RED STUB: real implementation lands in the green commit.
export type SpeakerType = "phone" | "tablet" | "laptop" | "bluetooth_speaker";

export interface DeviceSettings {
  muted: boolean;
  speakerType?: SpeakerType;
  levelGain: number;
  displayName?: string;
}

export function defaultDeviceSettings(): DeviceSettings {
  return { muted: false, levelGain: 1 };
}

export function effectiveGate(
  _nodeId: string,
  _devices: Record<string, Partial<DeviceSettings>>,
  _soloNodeIds: readonly string[],
): number {
  return 1;
}
