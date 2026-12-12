import { INTENSITY_PARAMS, type SurroundIntensity, type SurroundSpeed } from "@swarm/core";
import { PanelCard } from "@/components/ui/PanelCard";
import { SegmentedTabs } from "@/components/ui/SegmentedTabs";
import { StatusPill } from "@/components/ui/StatusPill";
import { Switch } from "@/components/ui/Switch";
import type { SurroundUiState } from "../hooks/useRoom";
import { PresetGrid } from "./surround/PresetGrid";

const INTENSITIES: SurroundIntensity[] = ["subtle", "balanced", "dramatic"];
const SPEEDS: SurroundSpeed[] = ["slow", "medium", "dynamic"];

function Label({ children, trailing }: { children: string; trailing?: React.ReactNode }) {
  return (
    <div className="mb-1.5 mt-3.5 flex items-center justify-between text-xs font-bold text-muted">
      {children}
      {trailing}
    </div>
  );
}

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
  const controlsOff = disabled || !surround.enabled;

  return (
    <PanelCard
      id="panel-surround"
      title="Automatic Surround"
      action={
        <Switch
          label="Automatic surround"
          checked={surround.enabled}
          disabled={disabled}
          onCheckedChange={(enabled) => onChange({ enabled })}
        />
      }
    >
      <p className="m-0 mb-3 text-xs leading-[1.4] text-muted">
        Set-and-forget fluctuation across your speakers. Equal-power crossfades
        keep the room full.
      </p>

      <div className={controlsOff ? "opacity-40" : undefined}>
        <PresetGrid
          presetId={surround.presetId}
          disabled={controlsOff}
          onSelect={(presetId) => onChange({ presetId, enabled: true })}
        />

        <Label
          trailing={
            <StatusPill tone="ok" mono className="!bg-transparent !p-0 font-normal">
              Floor guard ≥{(floor * 100).toFixed(0)}%
            </StatusPill>
          }
        >
          Intensity
        </Label>
        <SegmentedTabs<SurroundIntensity>
          label="Intensity"
          fullWidth
          value={surround.intensity}
          disabled={controlsOff}
          options={INTENSITIES.map((v) => ({ value: v, label: v }))}
          onChange={(v) => onChange({ intensity: v })}
        />

        <Label>Speed</Label>
        <SegmentedTabs<SurroundSpeed>
          label="Speed"
          fullWidth
          value={surround.speed}
          disabled={controlsOff}
          options={SPEEDS.map((v) => ({ value: v, label: v }))}
          onChange={(v) => onChange({ speed: v })}
        />
      </div>
    </PanelCard>
  );
}
