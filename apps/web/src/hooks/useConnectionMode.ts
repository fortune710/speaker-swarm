import type { ConnectionMode } from "@swarm/core/connection";
import { useCallback, useEffect, useState } from "react";
import { btBackendSupported } from "../lib/tauriBridge";
import { roomSettingsPlatform } from "../layout/RoomSettings";
import { usePlatform } from "./usePlatform";
import { useLocalMode } from "./useLocalMode";
import { useTauriRuntime } from "./useTauriRuntime";

/** The host's Cloud / Local network / Bluetooth choice, backed by the embedded relay state. */
export function useConnectionMode() {
  const local = useLocalMode();
  const isTauri = useTauriRuntime();
  const { os } = usePlatform();
  // Bluetooth rooms need a real Bluetooth backend on this OS; until one exists the card stays off.
  const [bluetoothAvailable, setBluetoothAvailable] = useState(false);
  useEffect(() => {
    if (!isTauri) return;
    void btBackendSupported().then(setBluetoothAvailable, () => setBluetoothAvailable(false));
  }, [isTauri]);
  const mode: ConnectionMode = local.enabled ? (local.mode ?? "lan") : "cloud";
  const setMode = useCallback(
    async (next: ConnectionMode) => {
      if (next === "cloud") await local.setEnabled(false);
      else await local.setEnabled(true, next);
    },
    [local],
  );
  return {
    mode,
    setMode,
    platform: roomSettingsPlatform({ isTauri, os }),
    bluetoothAvailable,
    busy: local.busy,
    error: local.error,
    ensureRelay: local.ensureRelay,
  };
}
