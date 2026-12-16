import type { ArtworkVariant } from "@/components/ui/Artwork";
import type { RepeatMode } from "@/lib/playlist";
import { NowPlaying } from "./transport/NowPlaying";
import { SkewReadout } from "./transport/SkewReadout";
import { ThrowToggle } from "./transport/ThrowToggle";
import { TransportControls } from "./transport/TransportControls";
import { VolumeControl } from "./transport/VolumeControl";

export function TransportBar({
  title,
  subtitle,
  artwork,
  artworkUrl,
  paused,
  sourceLabel,
  hideFavorite,
  playing,
  positionMs,
  durationMs,
  throwAllowed,
  skewMs,
  volume,
  muted,
  isHost,
  hasTrack,
  shuffle,
  repeat,
  canShuffle,
  canNext,
  favorite,
  onPlayPause,
  onSeek,
  onShuffle,
  onPrev,
  onNext,
  onRepeat,
  onToggleFavorite,
  onToggleThrow,
  onVolume,
  onToggleMute,
  osControlled,
}: {
  title: string;
  subtitle?: string;
  artwork: ArtworkVariant;
  artworkUrl?: string;
  paused?: boolean;
  sourceLabel?: string;
  hideFavorite?: boolean;
  playing: boolean;
  positionMs: number;
  durationMs: number;
  throwAllowed: boolean;
  skewMs: number | null;
  volume: number;
  muted: boolean;
  isHost: boolean;
  hasTrack: boolean;
  shuffle: boolean;
  repeat: RepeatMode;
  canShuffle: boolean;
  canNext: boolean;
  favorite: boolean;
  onPlayPause: () => void;
  onSeek: (ms: number) => void;
  onShuffle: () => void;
  onPrev: () => void;
  onNext: () => void;
  onRepeat: () => void;
  onToggleFavorite: () => void;
  onToggleMute: () => void;
  onToggleThrow: (allowed: boolean) => void;
  onVolume: (v: number) => void;
  /** The OS player is the source, so the buttons drive it. */
  osControlled?: boolean;
}) {
  return (
    <div className="mx-auto grid w-full max-w-[1800px] grid-cols-1 items-center gap-3 px-3 py-2 sm:grid-cols-[1fr_1.25fr_1fr] sm:gap-4 sm:px-4">
      <NowPlaying
        title={title}
        subtitle={subtitle}
        artwork={artwork}
        artworkUrl={artworkUrl}
        paused={paused}
        sourceLabel={sourceLabel}
        hideFavorite={hideFavorite}
        favorite={favorite}
        canFavorite={hasTrack}
        onToggleFavorite={onToggleFavorite}
      />
      <TransportControls
        playing={playing}
        positionMs={positionMs}
        durationMs={durationMs}
        isHost={isHost}
        hasTrack={hasTrack}
        shuffle={shuffle}
        repeat={repeat}
        canShuffle={canShuffle}
        canNext={canNext}
        onPlayPause={onPlayPause}
        onSeek={onSeek}
        onShuffle={onShuffle}
        onPrev={onPrev}
        onNext={onNext}
        onRepeat={onRepeat}
        osControlled={osControlled}
      />
      <div className="flex flex-wrap items-center justify-end gap-3.5">
        <ThrowToggle allowed={throwAllowed} disabled={!isHost} onChange={onToggleThrow} />
        <SkewReadout skewMs={skewMs} />
        <VolumeControl
          volume={volume}
          muted={muted}
          onVolume={onVolume}
          onToggleMute={onToggleMute}
        />
      </div>
    </div>
  );
}
