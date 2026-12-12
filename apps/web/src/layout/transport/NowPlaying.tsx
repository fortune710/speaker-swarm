import { HeartIcon } from "@/components/icons";
import { Artwork, type ArtworkVariant } from "@/components/ui/Artwork";
import { IconButton } from "@/components/ui/IconButton";
import { cn } from "@/lib/utils";

export function NowPlaying({
  title,
  subtitle,
  artwork,
  favorite,
  canFavorite,
  onToggleFavorite,
}: {
  title: string;
  subtitle?: string;
  artwork: ArtworkVariant;
  favorite: boolean;
  canFavorite: boolean;
  onToggleFavorite: () => void;
}) {
  return (
    <div className="flex min-w-0 items-center gap-3.5">
      <Artwork variant={artwork} size={56} />
      <div className="min-w-0">
        <b className="block truncate text-sm font-bold text-ink">{title}</b>
        {subtitle && <span className="block truncate text-xs text-muted">{subtitle}</span>}
      </div>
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
    </div>
  );
}
