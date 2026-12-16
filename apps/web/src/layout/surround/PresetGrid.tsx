import {
  BoltIcon,
  DriftIcon,
  OrbitIcon,
  PauseIcon,
  SplitIcon,
} from "@/components/icons";
import type { SurroundUiState } from "../../hooks/useRoom";
import { PresetButton } from "./PresetButton";

type PresetId = SurroundUiState["presetId"];

export function PresetGrid({
  presetId,
  disabled,
  onSelect,
}: {
  presetId: PresetId;
  disabled?: boolean;
  onSelect: (id: PresetId) => void;
}) {
  const real = (id: PresetId) => ({
    active: presetId === id,
    disabled,
    onClick: () => onSelect(id),
  });
  return (
    <div className="grid grid-cols-2 gap-2">
      <PresetButton title="Gentle Drift" blurb="Slow L↔R drift" Icon={DriftIcon} {...real("gentle_drift")} />
      <PresetButton title="Room Orbit" blurb="Circles the room" Icon={OrbitIcon} {...real("room_orbit")} />
      <PresetButton title="Energy-Reactive" blurb="Widens on beats" Icon={BoltIcon} {...real("energy_reactive")} />
      <PresetButton title="Smart Zone Split" blurb="Bass on big speakers" Icon={SplitIcon} {...real("zone_split")} />
      <PresetButton title="Static Hold" blurb="No motion" Icon={PauseIcon} {...real("noop")} />
    </div>
  );
}
