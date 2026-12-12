import { PanelCard } from "@/components/ui/PanelCard";
import { BrandHeader } from "./sidebar/BrandHeader";
import { InviteCard } from "./sidebar/InviteCard";
import { NavList, type WorkspaceNavId } from "./sidebar/NavList";
import { RoomLibrary } from "./sidebar/RoomLibrary";

export type { WorkspaceNavId };

export function Sidebar({
  code,
  joinUrl,
  deviceCount,
  activeNav,
  onNav,
  copied,
  onCopy,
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
  onShare: () => void;
  isHost?: boolean;
}) {
  return (
    <>
      <PanelCard contentClassName="flex flex-col px-1">
        <BrandHeader />
        <NavList active={activeNav} onNav={onNav} isHost={isHost} />
        <RoomLibrary roomTitle={`Room ${code}`} speakerCount={deviceCount} />
      </PanelCard>
      <InviteCard
        code={code}
        joinUrl={joinUrl}
        deviceCount={deviceCount}
        copied={copied}
        onCopy={onCopy}
        onShare={onShare}
      />
    </>
  );
}
