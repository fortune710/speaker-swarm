import type { ConnectionMode } from "@swarm/core/connection";
import { useCallback } from "react";
import { roomSettingsPlatform } from "../layout/RoomSettings";
import { usePlatform } from "./usePlatform";
import { useLocalMode } from "./useLocalMode";
import { useTauriRuntime } from "./useTauriRuntime";

/** Bluetooth rooms need the Bluetooth link on both ends; flipped on when it ships. */
export const BLUETOOTH_ROOMS_AVAILABLE = false;

/** The host's Cloud / Local network / Bluetooth choice, backed by the embedded relay state. */
export function useConnectionMode() {
  const local = useLocalMode();
  const isTauri = useTauriRuntime();
  const { os } = usePlatform();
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
    bluetoothAvailable: BLUETOOTH_ROOMS_AVAILABLE,
    busy: local.busy,
    error: local.error,
    ensureRelay: local.ensureRelay,
  };
}
