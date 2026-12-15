import { HeartIcon } from "@/components/icons";
import { Artwork, type ArtworkVariant } from "@/components/ui/Artwork";
import { IconButton } from "@/components/ui/IconButton";
import { cn } from "@/lib/utils";

export function NowPlaying({
  title,
  subtitle,
  artwork,
  artworkUrl,
  paused = false,
  sourceLabel,
  hideFavorite = false,
  favorite,
  canFavorite,
  onToggleFavorite,
}: {
  title: string;
  subtitle?: string;
  artwork: ArtworkVariant;
  /** Cover image from the OS now-playing, shown instead of the gradient tile. */
  artworkUrl?: string;
  /** The OS player is paused. */
  paused?: boolean;
  /** The app the OS track comes from (e.g. "Spotify"). */
  sourceLabel?: string;
  /** OS tracks are not in the room's library, so they cannot be favourited. */
  hideFavorite?: boolean;
  favorite: boolean;
  canFavorite: boolean;
  onToggleFavorite: () => void;
}) {
  const statusLine = [paused ? "Paused" : "", sourceLabel ? `from ${sourceLabel}` : ""]
    .filter(Boolean)
    .join(" · ");
  return (
    <div className="flex min-w-0 items-center gap-3.5">
      <Artwork variant={artwork} size={56} src={artworkUrl} />
      <div className="min-w-0">
        <b className="block truncate text-sm font-bold text-ink">{title}</b>
        {subtitle && <span className="block truncate text-xs text-muted">{subtitle}</span>}
        {statusLine && <span className="block truncate text-xs text-faint">{statusLine}</span>}
      </div>
      {!hideFavorite && (
      <IconButton
        label={favorite ? "Remove from favourites" : "Add to favourites"}
        tone="ghost"
        size={32}
        aria-pressed={favorite}
        disabled={!canFavorite}
        className={cn("ml-1.5", favorite && "text-accent hover:text-accent")}
        onClick={onToggleFavorite}
      >
        <HeartIcon size={18} filled={favorite} />
      </IconButton>
      )}
    </div>
  );
}
