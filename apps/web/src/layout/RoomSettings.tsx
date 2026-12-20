import { availableHostModes, type ConnectionMode, type HostPlatform } from "@swarm/core/connection";
import { Button } from "../components/ui/Button";
import { canUseLocalMode } from "../lib/localMode";
import type { OS } from "../lib/platform";
import { cn } from "../lib/utils";

/** Where this host runs: the desktop app can run all three modes, a plain browser only Cloud. */
export function roomSettingsPlatform(a: { isTauri: boolean; os: OS }): Extract<HostPlatform, "desktop" | "browser"> {
  return canUseLocalMode(a) ? "desktop" : "browser";
}

const COPY: Record<ConnectionMode, { title: string; line: string }> = {
  cloud: { title: "Cloud", line: "Works anywhere there is internet. Phones and browsers join by QR or code." },
  lan: { title: "Local network", line: "Same Wi-Fi, no internet needed. Phones join by QR or find the room nearby." },
  bluetooth: {
    title: "Bluetooth",
    line: "No Wi-Fi and no internet, short range. Phones find the room nearby. Only the Swarm app can join, not a browser.",
  },
};

export interface RoomSettingsDialogProps {
  open: boolean;
  onClose: () => void;
  onSelect: (mode: ConnectionMode) => void;
  mode: ConnectionMode;
  platform: Extract<HostPlatform, "desktop" | "browser">;
  /** False until the Bluetooth link ships in this build. */
  bluetoothAvailable: boolean;
  /** A room is running: the mode is fixed until it is closed. */
  live?: boolean;
  busy?: boolean;
  /** Live rooms only: ends the room so a different mode can be chosen. */
  onCloseRoom?: () => void;
}

/** Host-only "Room settings": pick how the room is reached. Disabled choices say why. */
export function RoomSettingsDialog(p: RoomSettingsDialogProps) {
  if (!p.open) return null;
  const options = availableHostModes({ platform: p.platform }).map((o) =>
    o.mode === "bluetooth" && o.enabled && !p.bluetoothAvailable
      ? { ...o, enabled: false, reason: "Bluetooth rooms are not available yet in this build." }
      : o,
  );
  return (
    <div className="fixed inset-0 z-50 grid place-items-center bg-black/60 px-4">
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Room settings"
        className="w-full max-w-md rounded-card border border-border-light bg-canvas p-5 text-left"
      >
        <h2 className="m-0 text-lg font-label text-ink">Room settings</h2>
        <p className="mt-1 text-sm text-muted">How should people reach this room?</p>
        {p.live && (
          <p className="mt-3 text-sm text-muted">
            This room is running. Close the room to change how it is reached; a new mode needs a new room.
          </p>
        )}
        <div role="radiogroup" aria-label="Connection mode" className="mt-4 flex flex-col gap-2">
          {options.map((o) => {
            const selected = p.mode === o.mode;
            const disabled = !o.enabled || p.live || p.busy;
            return (
              <button
                key={o.mode}
                type="button"
                role="radio"
                aria-checked={selected}
                disabled={disabled}
                onClick={() => p.onSelect(o.mode)}
                className={cn(
                  "rounded-card border px-4 py-3 text-left transition",
                  selected ? "border-accent" : "border-border-light",
                  "disabled:cursor-not-allowed disabled:opacity-60",
                )}
              >
                <span className="block text-sm font-label text-ink">{COPY[o.mode].title}</span>
                <span className="block text-xs text-muted">{o.enabled ? COPY[o.mode].line : o.reason}</span>
              </button>
            );
          })}
        </div>
        <div className="mt-5 flex justify-end gap-2">
          {p.live && p.onCloseRoom && (
            <Button variant="primary" size="sm" onClick={p.onCloseRoom}>
              Close room
            </Button>
          )}
          <Button variant="secondary" size="sm" onClick={p.onClose}>
            Done
          </Button>
        </div>
      </div>
    </div>
  );
}
