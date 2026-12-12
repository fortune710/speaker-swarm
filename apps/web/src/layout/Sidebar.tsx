import { Link } from "react-router-dom";
import { BrandLogo } from "../brand/BrandLogo";
import { QrCode } from "../components/QrCode";
import { PillButton } from "../components/ui/PillButton";
import { PanelCard } from "../components/ui/PanelCard";
import { clsx } from "clsx";

export type WorkspaceNavId =
  | "room"
  | "demo"
  | "sources"
  | "devices"
  | "settings";

const NAV: Array<{ id: WorkspaceNavId; label: string; hostOnly?: boolean }> = [
  { id: "room", label: "Room" },
  { id: "demo", label: "Demo pack", hostOnly: true },
  { id: "sources", label: "Sources", hostOnly: true },
  { id: "devices", label: "Devices" },
  { id: "settings", label: "Settings", hostOnly: true },
];

export function Sidebar({
  code,
  joinUrl,
  deviceCount,
  activeNav,
  onNav,
  copied,
  onCopy,
  canShare,
  onShare,
  isHost = true,
}: {
  code: string;
  joinUrl: string;
  deviceCount: number;
  activeNav: WorkspaceNavId;
  onNav: (id: WorkspaceNavId) => void;
  copied: boolean;
  onCopy: () => void;
  canShare: boolean;
  onShare: () => void;
  isHost?: boolean;
}) {
  const items = NAV.filter((item) => isHost || !item.hostOnly);

  return (
    <>
      <PanelCard className="!p-3">
        <Link to="/" className="no-underline">
          <BrandLogo size="sm" />
        </Link>
        <nav className="mt-4 flex flex-col gap-1" aria-label="Workspace">
          {items.map((item) => (
            <button
              key={item.id}
              type="button"
              className={clsx(
                "rounded-md px-3 py-2 text-left text-sm transition",
                activeNav === item.id
                  ? "bg-hover font-bold text-ink"
                  : "font-normal text-muted hover:bg-elevated hover:text-ink",
              )}
              onClick={() => onNav(item.id)}
            >
              {item.label}
            </button>
          ))}
        </nav>
        <div className="mt-4 rounded-md bg-elevated px-3 py-2">
          <div className="text-[11px] font-semibold uppercase tracking-wider text-faint">
            Active room
          </div>
          <div className="mt-0.5 font-mono text-sm font-bold tracking-[0.2em] text-ink">
            {code || "————"}
          </div>
        </div>
      </PanelCard>

      <PanelCard title="Room code" className="mt-auto">
        <p
          className="m-0 text-center font-mono text-4xl font-bold tracking-[0.35em] text-ink sm:text-5xl"
          aria-label="room code"
        >
          {code}
        </p>
        <div className="mx-auto mt-3 w-full max-w-[200px] overflow-hidden rounded-md bg-white p-3">
          <QrCode value={joinUrl} />
        </div>
        <p className="mt-3 text-center text-sm text-muted">
          <span className="font-mono font-bold text-ink">{deviceCount}</span>{" "}
          device{deviceCount === 1 ? "" : "s"} connected
        </p>
        <div className="mt-3 flex flex-wrap justify-center gap-2">
          <PillButton size="sm" onClick={onCopy}>
            {copied ? "Copied" : "Copy link"}
          </PillButton>
          {canShare && (
            <PillButton size="sm" variant="outline" onClick={onShare}>
              Share
            </PillButton>
          )}
        </div>
      </PanelCard>
    </>
  );
}
