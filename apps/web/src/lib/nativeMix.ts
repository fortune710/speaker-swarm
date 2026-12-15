// RED STUB: real implementation lands in the green commit.
import type { DeviceStateEntry } from "@swarm/core";

export type SetOutputMix = (id: string, gain: number, low?: number, high?: number) => Promise<void>;

export class NativeMixSync {
  constructor(
    _set: SetOutputMix,
    _owned: () => readonly string[],
  ) {}
  onDeviceState(_devices: readonly DeviceStateEntry[]): void {}
  onSpatialFrame(_mixes: Array<{ nodeId: string; gain: number; lowGain?: number; highGain?: number }>): void {}
  reset(): void {}
}
