import type { ComponentType } from "react";
import {
  GearIcon,
  GridIcon,
  HomeIcon,
  MusicIcon,
  SlidersIcon,
  type IconProps,
} from "@/components/icons";
import { cn } from "@/lib/utils";

export type WorkspaceNavId =
  | "room"
  | "demo"
  | "sources"
  | "devices"
  | "settings";

const NAV: Array<{
  id: WorkspaceNavId;
  label: string;
  Icon: ComponentType<IconProps>;
  hostOnly?: boolean;
}> = [
  { id: "room", label: "Room", Icon: HomeIcon },
  { id: "demo", label: "Demo pack", Icon: GridIcon, hostOnly: true },
  { id: "sources", label: "Sources", Icon: MusicIcon, hostOnly: true },
  { id: "devices", label: "Devices", Icon: SlidersIcon },
  { id: "settings", label: "Settings", Icon: GearIcon, hostOnly: true },
];

export function NavList({
  active,
  onNav,
  isHost,
}: {
  active: WorkspaceNavId;
  onNav: (id: WorkspaceNavId) => void;
  isHost: boolean;
}) {
  return (
    <nav className="flex flex-col" aria-label="Workspace">
      {NAV.filter((item) => isHost || !item.hostOnly).map(({ id, label, Icon }) => (
        <button
          key={id}
          type="button"
          aria-current={active === id ? "page" : undefined}
          className={cn(
            "flex items-center gap-3.5 rounded-[6px] px-3 py-2.5 text-left text-sm transition",
            active === id
              ? "bg-elevated font-bold text-ink"
              : "font-normal text-muted hover:text-ink",
          )}
          onClick={() => onNav(id)}
        >
          <Icon size={22} />
          {label}
        </button>
      ))}
    </nav>
  );
}
