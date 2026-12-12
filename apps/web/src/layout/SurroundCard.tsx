import { INTENSITY_PARAMS, type SurroundIntensity, type SurroundSpeed } from "@swarm/core";
import { clsx } from "clsx";
import { PillButton } from "../components/ui/PillButton";
import { PanelCard } from "../components/ui/PanelCard";
import { StatusPill } from "../components/ui/StatusPill";
import type { SurroundUiState } from "../hooks/useRoom";

const PRESETS: Array<{
  id: SurroundUiState["presetId"];
  title: string;
  blurb: string;
  placeholder?: boolean;
}> = [
  { id: "gentle_drift", title: "Gentle Drift", blurb: "Soft wander" },
  { id: "room_orbit", title: "Room Orbit", blurb: "Circular sweep" },
  { id: "noop", title: "Static Hold", blurb: "No motion", placeholder: true },
];

const INTENSITIES: SurroundIntensity[] = ["subtle", "balanced", "dramatic"];
const SPEEDS: SurroundSpeed[] = ["slow", "medium", "dynamic"];

export function SurroundCard({
  surround,
  disabled,
  onChange,
}: {
  surround: SurroundUiState;
  disabled?: boolean;
  onChange: (patch: Partial<SurroundUiState> & { enabled?: boolean }) => void;
}) {
  const floor = INTENSITY_PARAMS[surround.intensity].floor;

  return (
    <PanelCard
      id="panel-settings"
      title="Automatic Surround"
      action={
        <label className="inline-flex cursor-pointer items-center gap-2 text-xs font-semibold text-muted">
          <span className="sr-only">Master toggle</span>
          <input
            type="checkbox"
            className="peer sr-only"
            checked={surround.enabled}
            disabled={disabled}
            onChange={(e) => onChange({ enabled: e.target.checked })}
          />
          <span
            className={clsx(
              "relative h-6 w-11 rounded-pill transition peer-focus-visible:ring-2 peer-focus-visible:ring-accent peer-focus-visible:ring-offset-2 peer-focus-visible:ring-offset-panel",
              surround.enabled ? "bg-accent" : "bg-elevated",
              disabled && "opacity-50",
            )}
          >
            <span
              className={clsx(
                "absolute top-0.5 left-0.5 h-5 w-5 rounded-full bg-ink transition",
                surround.enabled && "translate-x-5 bg-on-accent",
              )}
            />
          </span>
        </label>
      }
    >
      <div className="mb-3 flex items-center justify-between gap-2">
        <StatusPill tone="ok" mono>
          Floor guard ≥{(floor * 100).toFixed(0)}%
        </StatusPill>
      </div>

      <div className="grid grid-cols-2 gap-2">
        {PRESETS.map((preset) => {
          const active = surround.presetId === preset.id;
          return (
            <button
              key={preset.id}
              type="button"
              disabled={disabled}
              aria-pressed={active}
              className={clsx(
                "rounded-md border p-3 text-left transition",
                active
                  ? "border-accent bg-[rgba(30,215,96,0.08)]"
                  : "border-transparent bg-elevated hover:bg-hover",
                disabled && "opacity-50",
              )}
              onClick={() => onChange({ presetId: preset.id, enabled: true })}
            >
              <div className="text-sm font-bold text-ink">{preset.title}</div>
              <div className="mt-0.5 text-xs text-muted">
                {preset.blurb}
                {preset.placeholder ? " · hold" : ""}
              </div>
            </button>
          );
        })}
        <div className="rounded-md border border-dashed border-border bg-elevated/40 p-3 text-left">
          <div className="text-sm font-bold text-faint">Wave Pass</div>
          <div className="mt-0.5 text-xs text-faint">Coming soon</div>
        </div>
      </div>

      <div className="mt-4">
        <div className="mb-2 text-xs font-semibold uppercase tracking-wider text-faint">
          Intensity
        </div>
        <div className="flex flex-wrap gap-2">
          {INTENSITIES.map((v) => (
            <PillButton
              key={v}
              size="sm"
              active={surround.intensity === v}
              disabled={disabled}
              onClick={() => onChange({ intensity: v })}
            >
              {v}
            </PillButton>
          ))}
        </div>
      </div>

      <div className="mt-4">
        <div className="mb-2 text-xs font-semibold uppercase tracking-wider text-faint">
          Speed
        </div>
        <div className="flex flex-wrap gap-2">
          {SPEEDS.map((v) => (
            <PillButton
              key={v}
              size="sm"
              active={surround.speed === v}
              disabled={disabled}
              onClick={() => onChange({ speed: v })}
            >
              {v}
            </PillButton>
          ))}
        </div>
      </div>
    </PanelCard>
  );
}
