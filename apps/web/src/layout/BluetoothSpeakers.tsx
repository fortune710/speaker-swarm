import type { useBluetoothSpeakers } from "../hooks/useBluetoothSpeakers";
import { BluetoothSpeakersPanel } from "./BluetoothSpeakersPanel";

/**
 * The panel for the desktop Bluetooth speakers. The state lives in `useBluetoothSpeakers`,
 * called from a component that stays mounted, so opening Settings does not stop playback.
 */
export function BluetoothSpeakers({ speakers: s }: { speakers: ReturnType<typeof useBluetoothSpeakers> }) {
  return (
    <BluetoothSpeakersPanel
      endpoints={s.endpoints}
      selected={s.selected}
      offsets={s.offsets}
      running={s.running}
      error={s.error}
      onToggle={s.toggle}
      onStart={() => void s.start()}
      onStop={() => void s.stop()}
      onOffset={(id, ms) => void s.setOffset(id, ms)}
    />
  );
}
