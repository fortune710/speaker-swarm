import { useBluetoothSpeakers } from "../hooks/useBluetoothSpeakers";
import { usePlatform } from "../hooks/usePlatform";
import { useTauriRuntime } from "../hooks/useTauriRuntime";
import { canUseNativeOutput } from "../lib/nativeOutput";
import type { SignalingClient } from "../signaling/SignalingClient";
import { BluetoothSpeakersPanel } from "./BluetoothSpeakersPanel";

/** Connects the panel to the desktop output commands. Inert outside the desktop app. */
export function BluetoothSpeakers({ client }: { client?: SignalingClient }) {
  const isTauri = useTauriRuntime();
  const { os } = usePlatform();
  const s = useBluetoothSpeakers(canUseNativeOutput({ isTauri, os }), client);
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
