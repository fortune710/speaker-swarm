import { VolIcon, VolMuteIcon } from "@/components/icons";
import { IconButton } from "@/components/ui/IconButton";
import { Slider } from "@/components/ui/Slider";

export function VolumeControl({
  volume,
  muted,
  onVolume,
  onToggleMute,
}: {
  volume: number;
  muted: boolean;
  onVolume: (v: number) => void;
  onToggleMute: () => void;
}) {
  const silent = muted || volume === 0;
  return (
    <div className="flex items-center gap-1 text-muted">
      <IconButton
        label={silent ? "Unmute" : "Mute"}
        tone="ghost"
        size={32}
        aria-pressed={silent}
        onClick={onToggleMute}
      >
        {silent ? <VolMuteIcon size={20} /> : <VolIcon size={20} />}
      </IconButton>
      <Slider
        className="w-24"
        aria-label="Master volume"
        min={0}
        max={1}
        step={0.01}
        value={muted ? 0 : volume}
        onChange={(e) => onVolume(Number(e.target.value))}
      />
    </div>
  );
}
