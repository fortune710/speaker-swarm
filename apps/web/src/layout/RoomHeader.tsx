import { PillButton } from "../components/ui/PillButton";
import { SegmentedControl } from "../components/ui/SegmentedControl";
import { StatusPill } from "../components/ui/StatusPill";

export type StageMode = "surround" | "throw" | "static";

export function RoomHeader({
  roomTitle,
  liveCount,
  syncMs,
  calibLabel,
  calibTone,
  btBridgeCount,
  mode,
  onMode,
  onCalibrate,
  onSkipCalib,
  isHost,
}: {
  roomTitle: string;
  liveCount: number;
  syncMs: number | null;
  calibLabel: string;
  calibTone: "ok" | "warn" | "neutral" | "info";
  btBridgeCount: number;
  mode: StageMode;
  onMode: (mode: StageMode) => void;
  onCalibrate: () => void;
  onSkipCalib: () => void;
  isHost: boolean;
}) {
  return (
    <header className="rounded-lg bg-panel p-4 shadow-card">
      <div className="flex flex-col gap-4 xl:flex-row xl:items-start xl:justify-between">
        <div className="min-w-0">
          <h1 className="m-0 truncate text-xl font-bold text-ink sm:text-2xl">
            {roomTitle}
          </h1>
          <div className="mt-2 flex flex-wrap gap-2">
            <StatusPill tone="ok">
              {liveCount} speaker{liveCount === 1 ? "" : "s"} live
            </StatusPill>
            <StatusPill tone="neutral" mono>
              Sync {syncMs === null ? "—" : `±${Math.abs(syncMs).toFixed(1)} ms`}
            </StatusPill>
            <StatusPill tone={calibTone}>{calibLabel}</StatusPill>
            <StatusPill tone={btBridgeCount > 0 ? "info" : "neutral"}>
              {btBridgeCount} BT bridge{btBridgeCount === 1 ? "" : "s"}
            </StatusPill>
          </div>
        </div>

        <div className="flex flex-col items-stretch gap-3 sm:flex-row sm:items-center">
          <SegmentedControl
            value={mode}
            onChange={onMode}
            disabled={!isHost}
            label="Room mode"
            options={[
              { value: "surround", label: "Surround" },
              { value: "throw", label: "Throw" },
              { value: "static", label: "Static" },
            ]}
          />
          {isHost && (
            <div className="flex flex-wrap gap-2">
              <PillButton variant="primary" size="lg" onClick={onCalibrate}>
                Calibrate
              </PillButton>
              <PillButton variant="ghost" size="sm" onClick={onSkipCalib}>
                Skip / manual
              </PillButton>
            </div>
          )}
        </div>
      </div>
    </header>
  );
}
