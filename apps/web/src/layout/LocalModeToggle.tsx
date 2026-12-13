import type { PlatformInfo } from "../lib/platform";

export interface LocalModeToggleProps {
  enabled: boolean;
  onChange: (enabled: boolean) => void;
  /** Override for tests; defaults to usePlatform(). */
  platform?: PlatformInfo;
}

/** Desktop-only "Use local network" switch. Renders nothing on web/mobile. */
export function LocalModeToggle(_props: LocalModeToggleProps): JSX.Element | null {
  throw new Error("not implemented: DEF-224 LocalModeToggle");
}
