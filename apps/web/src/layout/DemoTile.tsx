import { PlayIcon } from "@/components/icons";
import { Artwork, type ArtworkVariant } from "@/components/ui/Artwork";

/** 64px horizontal demo tile with a hover play button (mockup `.demo`). */
export function DemoTile({
  title,
  subtitle,
  variant,
  disabled,
  onClick,
}: {
  title: string;
  subtitle: string;
  variant: ArtworkVariant;
  disabled?: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      disabled={disabled}
      onClick={onClick}
      className="group relative flex h-16 items-center gap-3 overflow-hidden rounded-[6px] bg-white/[0.07] text-left transition-colors hover:bg-white/[0.14] disabled:cursor-not-allowed disabled:opacity-50"
    >
      <Artwork variant={variant} size={64} square className="shadow-dialog" />
      <div className="min-w-0 pr-3">
        <b className="block truncate text-sm font-bold text-ink">{title}</b>
        <span className="block truncate text-xs text-muted">{subtitle}</span>
      </div>
      <span className="absolute right-2.5 grid h-[34px] w-[34px] translate-y-1.5 place-items-center rounded-full bg-accent text-on-accent opacity-0 shadow-dialog transition duration-200 group-hover:translate-y-0 group-hover:opacity-100 group-focus-visible:translate-y-0 group-focus-visible:opacity-100">
        <PlayIcon size={16} />
      </span>
    </button>
  );
}
