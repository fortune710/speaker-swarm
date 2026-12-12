import { clsx } from "clsx";
import { PillButton } from "../components/ui/PillButton";
import { StatusPill } from "../components/ui/StatusPill";

export function TransportBar({
  title,
  subtitle,
  artworkClass,
  playing,
  positionMs,
  durationMs,
  throwAllowed,
  skewMs,
  volume,
  isHost,
  onPlayPause,
  onSeek,
  onToggleThrow,
  onVolume,
}: {
  title: string;
  subtitle?: string;
  artworkClass?: string;
  playing: boolean;
  positionMs: number;
  durationMs: number;
  throwAllowed: boolean;
  skewMs: number | null;
  volume: number;
  isHost: boolean;
  onPlayPause: () => void;
  onSeek: (ms: number) => void;
  onToggleThrow: (allowed: boolean) => void;
  onVolume: (v: number) => void;
}) {
  const progress =
    durationMs > 0 ? Math.min(100, (positionMs / durationMs) * 100) : 0;

  return (
    <div className="mx-auto flex w-full max-w-[1600px] flex-col gap-2 px-3 py-2 sm:flex-row sm:items-center sm:gap-4 sm:px-4 sm:py-3">
      <div className="flex min-w-0 flex-1 items-center gap-3">
        <div
          className={clsx(
            "h-12 w-12 shrink-0 rounded-md bg-gradient-to-br shadow-card",
            artworkClass ?? "from-[#1ed760] via-[#11998e] to-[#1f1f1f]",
          )}
          aria-hidden
        />
        <div className="min-w-0">
          <div className="truncate text-sm font-bold text-ink">{title}</div>
          {subtitle && (
            <div className="truncate text-xs text-muted">{subtitle}</div>
          )}
        </div>
      </div>

      <div className="flex min-w-0 flex-[1.4] flex-col items-center gap-1">
        <div className="flex items-center gap-2">
          <PillButton
            size="sm"
            variant="primary"
            className="!rounded-full !px-3 !py-2"
            disabled={!isHost}
            onClick={onPlayPause}
            aria-label={playing ? "Pause" : "Play"}
          >
            {playing ? "❚❚" : "▶"}
          </PillButton>
        </div>
        <div className="flex w-full max-w-md items-center gap-2">
          <span className="w-10 text-right font-mono text-[10px] text-faint">
            {fmt(positionMs)}
          </span>
          <input
            type="range"
            className="w-full accent-accent"
            min={0}
            max={Math.max(1, durationMs)}
            value={Math.min(positionMs, durationMs || 1)}
            disabled={!isHost || durationMs <= 0}
            onChange={(e) => onSeek(Number(e.target.value))}
            aria-label="Scrubber"
          />
          <span className="w-10 font-mono text-[10px] text-faint">
            {fmt(durationMs)}
          </span>
        </div>
        <div
          className="pointer-events-none -mt-1 hidden h-0.5 w-full max-w-md overflow-hidden rounded-pill bg-elevated sm:block"
          aria-hidden
        >
          <div className="h-full bg-accent" style={{ width: `${progress}%` }} />
        </div>
      </div>

      <div className="flex flex-1 flex-wrap items-center justify-end gap-3">
        <label className="inline-flex items-center gap-2 text-xs font-semibold text-muted">
          <input
            type="checkbox"
            className="accent-accent"
            checked={throwAllowed}
            disabled={!isHost}
            onChange={(e) => onToggleThrow(e.target.checked)}
          />
          Throwing
        </label>
        <StatusPill tone={skewMs !== null && Math.abs(skewMs) > 15 ? "warn" : "neutral"} mono>
          skew {skewMs === null ? "—" : `${skewMs >= 0 ? "+" : ""}${skewMs.toFixed(1)} ms`}
        </StatusPill>
        <label className="flex min-w-[7rem] items-center gap-2 text-xs text-muted">
          Vol
          <input
            type="range"
            className="w-24 accent-accent"
            min={0}
            max={1}
            step={0.01}
            value={volume}
            onChange={(e) => onVolume(Number(e.target.value))}
            aria-label="Master volume"
          />
        </label>
      </div>
    </div>
  );
}

function fmt(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  const m = Math.floor(s / 60);
  const r = s % 60;
  return `${m}:${r.toString().padStart(2, "0")}`;
}
