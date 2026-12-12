import { StatusPill } from "@/components/ui/StatusPill";

export type Tone = "ok" | "warn" | "neutral" | "info";

export function RoomTitleBlock({
  eyebrow,
  title,
  liveCount,
  syncMs,
  calibLabel,
  calibTone,
  btBridgeCount,
}: {
  eyebrow: string;
  title: string;
  liveCount: number;
  syncMs: number | null;
  calibLabel: string;
  calibTone: Tone;
  btBridgeCount: number;
}) {
  return (
    <div className="min-w-0">
      <div className="truncate text-xs font-bold text-near-white">{eyebrow}</div>
      <h1 className="m-0 mb-2 mt-0.5 truncate text-[34px] font-extrabold leading-[1.1] tracking-[-0.8px] text-ink">
        {title}
      </h1>
      <div className="flex flex-wrap items-center gap-2">
        <StatusPill tone="neutral" dot>
          {liveCount} speaker{liveCount === 1 ? "" : "s"} live
        </StatusPill>
        <StatusPill mono>
          Sync {syncMs === null ? "0 ms" : `±${Math.abs(syncMs).toFixed(1)} ms`}
        </StatusPill>
        <StatusPill tone={calibTone}>{calibLabel}</StatusPill>
        <StatusPill tone={btBridgeCount > 0 ? "info" : "neutral"}>
          {btBridgeCount} BT bridge{btBridgeCount === 1 ? "" : "s"}
        </StatusPill>
      </div>
    </div>
  );
}
