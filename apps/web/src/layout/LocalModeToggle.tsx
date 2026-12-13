import { Switch } from "../components/ui/Switch";
import { useTauriRuntime } from "../hooks/useTauriRuntime";
import { usePlatform } from "../hooks/usePlatform";
import { canUseLocalMode } from "../lib/localMode";
import type { PlatformInfo } from "../lib/platform";

export interface LocalModeToggleProps {
  enabled: boolean;
  onChange: (enabled: boolean) => void;
  disabled?: boolean;
  /** Override for tests; defaults to usePlatform(). */
  platform?: PlatformInfo;
}

/** Desktop-only "Use local network" switch. Renders nothing on web and mobile. */
export function LocalModeToggle({ enabled, onChange, disabled, platform }: LocalModeToggleProps) {
  const isTauri = useTauriRuntime();
  const detected = usePlatform();
  const { os } = platform ?? detected;
  if (!canUseLocalMode({ isTauri, os })) return null;

  return (
    <div className="mx-auto mt-6 flex max-w-sm items-center justify-between gap-4 rounded-card border border-border-light px-4 py-3 text-left">
      <div>
        <p className="m-0 text-sm font-label text-ink">Use local network</p>
        <p className="m-0 text-xs text-muted">Host on this Wi-Fi with no internet. Phones join by QR.</p>
      </div>
      <Switch checked={enabled} onCheckedChange={onChange} disabled={disabled} label="Use local network" />
    </div>
  );
}
