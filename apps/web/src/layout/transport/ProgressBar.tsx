import { Slider } from "@/components/ui/Slider";
import { formatTime } from "./format";

export function ProgressBar({
  positionMs,
  durationMs,
  disabled,
  onSeek,
}: {
  positionMs: number;
  durationMs: number;
  disabled?: boolean;
  onSeek: (ms: number) => void;
}) {
  return (
    <div className="flex w-full max-w-[560px] items-center gap-2.5 text-[11.5px] text-muted">
      <span className="w-10 text-right font-mono">{formatTime(positionMs)}</span>
      <Slider
        className="flex-1"
        aria-label="Scrubber"
        min={0}
        max={Math.max(1, durationMs)}
        value={Math.min(positionMs, durationMs || 1)}
        disabled={disabled || durationMs <= 0}
        onChange={(e) => onSeek(Number(e.target.value))}
      />
      <span className="w-10 font-mono">{formatTime(durationMs)}</span>
    </div>
  );
}
