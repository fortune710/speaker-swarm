export type SpeakerType = "phone" | "tablet" | "laptop" | "bluetooth_speaker";

/** What the host has chosen for one speaker (DEF-230). */
export interface DeviceSettings {
  muted: boolean;
  speakerType?: SpeakerType;
  /** Linear gain from "Match volumes"; 1 = untouched. Only ever attenuates. */
  levelGain: number;
  displayName?: string;
}

export function defaultDeviceSettings(): DeviceSettings {
  return { muted: false, levelGain: 1 };
}

/**
 * The gain a device applies on top of everything else: 0 when muted, or when other devices are
 * soloed and this one is not; otherwise its level-match gain. Mute wins over solo.
 */
export function effectiveGate(
  nodeId: string,
  devices: Record<string, Partial<DeviceSettings>>,
  soloNodeIds: readonly string[],
): number {
  const own = devices[nodeId];
  if (own?.muted) return 0;
  if (soloNodeIds.length > 0 && !soloNodeIds.includes(nodeId)) return 0;
  return own?.levelGain ?? 1;
}

export interface DeviceStateEntry {
  nodeId: string;
  muted: boolean;
  solo: boolean;
  levelGain: number;
}

// RED STUB: real implementation lands in the green commit.
export function gateFromState(_nodeId: string, _devices: readonly DeviceStateEntry[]): number {
  return 1;
}
