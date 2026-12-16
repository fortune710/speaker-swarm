import { NextIcon, PrevIcon, RepeatIcon, ShuffleIcon } from "@/components/icons";
import { IconButton } from "@/components/ui/IconButton";
import { PlayButton } from "@/components/ui/PlayButton";
import type { RepeatMode } from "@/lib/playlist";
import { cn } from "@/lib/utils";
import { ProgressBar } from "./ProgressBar";

export function TransportControls({
  playing,
  positionMs,
  durationMs,
  isHost,
  hasTrack,
  shuffle,
  repeat,
  canShuffle,
  canNext,
  onPlayPause,
  onSeek,
  onShuffle,
  onPrev,
  onNext,
  onRepeat,
  osControlled = false,
}: {
  playing: boolean;
  positionMs: number;
  durationMs: number;
  isHost: boolean;
  hasTrack: boolean;
  shuffle: boolean;
  repeat: RepeatMode;
  canShuffle: boolean;
  canNext: boolean;
  onPlayPause: () => void;
  onSeek: (ms: number) => void;
  onShuffle: () => void;
  onPrev: () => void;
  onNext: () => void;
  onRepeat: () => void;
  /** The OS player is the source: only play/pause, previous and next apply. */
  osControlled?: boolean;
}) {
  const on = (active: boolean) => (active ? "text-accent hover:text-accent" : "");
  return (
    <div className="flex min-w-0 flex-col items-center gap-2">
      <div className="flex items-center gap-3">
        <IconButton
          label={shuffle ? "Shuffle on" : "Shuffle off"}
          tone="ghost"
          size={32}
          aria-pressed={shuffle}
          disabled={!isHost || !canShuffle || osControlled}
          className={on(shuffle)}
          onClick={onShuffle}
        >
          <ShuffleIcon size={18} />
        </IconButton>
        <IconButton
          label="Previous"
          tone="ghost"
          size={32}
          disabled={!isHost || !hasTrack}
          className="text-ink"
          onClick={onPrev}
        >
          <PrevIcon size={20} />
        </IconButton>
        <PlayButton playing={playing} disabled={!isHost} onClick={onPlayPause} />
        <IconButton
          label="Next"
          tone="ghost"
          size={32}
          disabled={!isHost || !canNext}
          className="text-ink"
          onClick={onNext}
        >
          <NextIcon size={20} />
        </IconButton>
        <IconButton
          label={repeat === "off" ? "Repeat off" : repeat === "all" ? "Repeat all" : "Repeat one"}
          tone="ghost"
          size={32}
          aria-pressed={repeat !== "off"}
          disabled={!isHost || osControlled}
          className={cn("relative", on(repeat !== "off"))}
          onClick={onRepeat}
        >
          <RepeatIcon size={18} />
          {repeat === "one" && (
            <span className="absolute right-0.5 top-0.5 text-[9px] font-extrabold leading-none">1</span>
          )}
        </IconButton>
      </div>
      <ProgressBar
        positionMs={positionMs}
        durationMs={durationMs}
        disabled={!isHost || osControlled}
        onSeek={onSeek}
      />
    </div>
  );
}
