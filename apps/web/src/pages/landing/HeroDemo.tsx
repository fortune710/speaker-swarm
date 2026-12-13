import { useState } from "react";
import { RoomMap } from "../../components/RoomMap";
import { MapFrame } from "../../layout/MapOverlays";
import { MapHint } from "../../layout/MapHint";
import { ModeTabs, type StageMode } from "../../layout/header/ModeTabs";
import { useDemoSwarm } from "./useDemoSwarm";

/** Live, playable copy of the host's room map for the landing page. */
export function HeroDemo() {
  const [mode, setMode] = useState<StageMode>("surround");
  const { devices, sounds, dragDevice, swipe } = useDemoSwarm(mode);

  return (
    <div className="mx-auto mt-14 w-full max-w-4xl rounded-3xl border border-border-strong bg-panel p-4 text-left shadow-[0_30px_80px_rgba(0,0,0,0.6)] sm:p-5">
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <div>
          <p className="m-0 text-xs text-muted">Try it · Room 7 × 4 m</p>
          <p className="m-0 text-lg font-bold text-ink">Living room</p>
        </div>
        <ModeTabs mode={mode} onMode={setMode} />
      </div>
      <MapFrame
        caption="Room map · drag speakers to fine-tune"
        hint={<MapHint mode={mode} />}
        micOn={false}
      >
        <RoomMap
          devices={devices}
          sounds={sounds}
          height={380}
          pad={56}
          interactive
          showHint={false}
          onDragDevice={dragDevice}
          onSwipe={swipe}
        />
      </MapFrame>
    </div>
  );
}
