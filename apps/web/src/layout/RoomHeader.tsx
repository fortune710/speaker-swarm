import { MicIcon } from "@/components/icons";
import { Button } from "@/components/ui/Button";
import { ModeTabs, type StageMode } from "./header/ModeTabs";
import { RoomTitleBlock, type Tone } from "./header/RoomTitleBlock";

export type { StageMode };

export function RoomHeader({
  roomTitle,
  joinLink,
  liveCount,
  syncMs,
  calibLabel,
  calibTone,
  btBridgeCount,
  mode,
  onMode,
  onCalibrate,
  onSkipCalib,
  onSettings,
  onCloseRoom,
  isHost,
}: {
  roomTitle: string;
  /** Short join address shown beside the "Room" eyebrow. */
  joinLink: string;
  liveCount: number;
  syncMs: number | null;
  calibLabel: string;
  calibTone: Tone;
  btBridgeCount: number;
  mode: StageMode;
  onMode: (mode: StageMode) => void;
  onCalibrate: () => void;
  onSkipCalib: () => void;
  /** Opens Room settings (host only). */
  onSettings?: () => void;
  /** Asks to end the room (host only). */
  onCloseRoom?: () => void;
  isHost: boolean;
}) {
  return (
    <header className="flex flex-col gap-4 xl:flex-row xl:items-end xl:justify-between">
      <RoomTitleBlock
        eyebrow={`Room · ${joinLink}`}
        title={roomTitle}
        liveCount={liveCount}
        syncMs={syncMs}
        calibLabel={calibLabel}
        calibTone={calibTone}
        btBridgeCount={btBridgeCount}
      />
      <div className="flex flex-wrap items-center gap-2.5">
        <ModeTabs mode={mode} onMode={onMode} disabled={!isHost} />
        {isHost && (
          <>
            <Button
              variant="primary"
              uppercase
              icon={<MicIcon size={16} />}
              onClick={onCalibrate}
            >
              Calibrate
            </Button>
            {onSettings && (
              <Button variant="ghost" size="sm" onClick={onSettings}>
                Room settings
              </Button>
            )}
            <Button variant="ghost" size="sm" onClick={onSkipCalib}>
              Skip / manual
            </Button>
            {onCloseRoom && (
              <Button variant="ghost" size="sm" onClick={onCloseRoom}>
                Close room
              </Button>
            )}
          </>
        )}
      </div>
    </header>
  );
}
