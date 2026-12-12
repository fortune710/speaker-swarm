import { PlusIcon } from "@/components/icons";
import { Artwork } from "@/components/ui/Artwork";
import { IconButton } from "@/components/ui/IconButton";
import { StatusPill } from "@/components/ui/StatusPill";

/**
 * "Your rooms" list. Only the current room is real; saved rooms are not
 * supported yet, so the add button and placeholder row are disabled.
 */
export function RoomLibrary({
  roomTitle,
  speakerCount,
}: {
  roomTitle: string;
  speakerCount: number;
}) {
  return (
    <section aria-label="Your rooms">
      <div className="flex items-center justify-between px-3 pb-2 pt-4 text-sm font-bold text-muted">
        Your rooms
        <IconButton label="New room (coming soon)" size={30} tone="ghost" disabled>
          <PlusIcon />
        </IconButton>
      </div>
      <div className="flex items-center gap-3 rounded-[6px] bg-elevated p-2">
        <Artwork variant="city" size={44} />
        <div className="min-w-0">
          <b className="block truncate text-sm font-bold text-accent">{roomTitle}</b>
          <span className="text-xs text-muted">
            {speakerCount} speaker{speakerCount === 1 ? "" : "s"} · Live
          </span>
        </div>
      </div>
      <div className="mt-1 flex items-center justify-between rounded-[6px] p-2 opacity-60">
        <span className="px-1 text-xs text-muted">Saved rooms</span>
        <StatusPill>Soon</StatusPill>
      </div>
    </section>
  );
}
