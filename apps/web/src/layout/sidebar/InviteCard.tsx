import { LinkIcon, ShareIcon } from "@/components/icons";
import { Card, CardContent } from "@/components/motion/card";
import { QrCode } from "@/components/QrCode";
import { Button } from "@/components/ui/Button";

export function InviteCard({
  code,
  joinUrl,
  deviceCount,
  copied,
  onCopy,
  onShare,
}: {
  code: string;
  joinUrl: string;
  deviceCount: number;
  copied: boolean;
  onCopy: () => void;
  onShare: () => void;
}) {
  return (
    <Card
      size="compact"
      aria-label="Invite"
      className="mt-auto border-border-strong bg-panel text-ink"
    >
      <CardContent className="grid grid-cols-[1fr_96px] items-center gap-x-3 gap-y-1">
        <h4 className="m-0 text-xs font-bold uppercase tracking-[1.4px] text-muted">
          Room code
        </h4>
        <div className="col-start-2 row-span-3 row-start-1 overflow-hidden rounded-[6px] bg-white p-1.5">
          <QrCode value={joinUrl} />
        </div>
        <p
          className="m-0 font-mono text-[34px] font-bold leading-[1.1] tracking-[0.18em] text-ink"
          aria-label="room code"
        >
          {code || "————"}
        </p>
        <p className="m-0 text-xs text-muted">
          <span className="font-mono font-bold text-ink">{deviceCount}</span>{" "}
          device{deviceCount === 1 ? "" : "s"} connected
        </p>
        <div className="col-span-2 mt-2.5 flex gap-2">
          <Button
            size="sm"
            className="flex-1"
            icon={<LinkIcon size={16} />}
            onClick={onCopy}
          >
            {copied ? "Copied" : "Copy link"}
          </Button>
          <Button
            size="sm"
            className="flex-1"
            icon={<ShareIcon size={16} />}
            onClick={onShare}
          >
            Share
          </Button>
        </div>
      </CardContent>
    </Card>
  );
}
