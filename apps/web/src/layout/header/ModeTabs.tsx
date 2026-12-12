import { HandIcon, OrbitIcon, TargetIcon } from "@/components/icons";
import { SegmentedTabs } from "@/components/ui/SegmentedTabs";

export type StageMode = "surround" | "throw" | "static";

const MODES = [
  { value: "surround", label: "Surround", icon: <OrbitIcon size={16} /> },
  { value: "throw", label: "Throw", icon: <HandIcon size={16} /> },
  { value: "static", label: "Static", icon: <TargetIcon size={16} /> },
] as const;

export function ModeTabs({
  mode,
  onMode,
  disabled,
}: {
  mode: StageMode;
  onMode: (mode: StageMode) => void;
  disabled?: boolean;
}) {
  return (
    <SegmentedTabs<StageMode>
      label="Room mode"
      value={mode}
      onChange={onMode}
      disabled={disabled}
      icons="selected"
      options={MODES}
    />
  );
}
