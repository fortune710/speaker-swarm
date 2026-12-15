import type { OutputEndpoint } from "../lib/tauriBridge";
import type { PlatformInfo } from "../lib/platform";

export interface BluetoothSpeakersPanelProps {
  endpoints: OutputEndpoint[];
  selected: string[];
  /** Per-speaker delay in ms (how late it sounds on its own). */
  offsets: Record<string, number>;
  running: boolean;
  error?: string | null;
  onToggle: (id: string) => void;
  onStart: () => void;
  onStop: () => void;
  onOffset: (id: string, offsetMs: number) => void;
  /** Override for tests; defaults to usePlatform(). */
  platform?: PlatformInfo;
}

export function BluetoothSpeakersPanel(_props: BluetoothSpeakersPanelProps) {
  return null;
}
