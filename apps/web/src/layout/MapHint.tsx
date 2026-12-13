import type { StageMode } from "./header/ModeTabs";

const MODE_HINT: Record<StageMode, { name: string; text: string }> = {
  surround: { name: "Surround", text: "drag the sound to hand it off" },
  throw: { name: "Throw mode", text: "flick the sound toward any speaker" },
  static: { name: "Static", text: "place the sound anywhere; speakers mix by distance" },
};

/** Caption pill text under the room map, per mode. */
export function MapHint({ mode }: { mode: StageMode }) {
  const h = MODE_HINT[mode];
  return (
    <>
      <b className="text-ink">{h.name}</b> · {h.text}
    </>
  );
}

