import { useCallback, useState, useSyncExternalStore } from "react";
import { resolveSignalingUrl } from "../lib/localMode";
import {
  getLocalModeState,
  resetLocalModeState,
  setLocalModeState,
  subscribeLocalMode,
} from "../lib/localModeStore";
import { startLanRelay, stopLanRelay } from "../lib/tauriBridge";
import { getSignalingClient } from "../signaling/SignalingClient";

/** Start (or reuse) the relay; QR links use its LAN origin, signaling its loopback one. */
async function startAndPoint(): Promise<void> {
  const { origin, hostOrigin } = await startLanRelay();
  setLocalModeState({ enabled: true, relayOrigin: origin });
  getSignalingClient().setUrl(resolveSignalingUrl({ localMode: true, relayOrigin: hostOrigin, location }));
}

/** Turns the embedded LAN relay on/off and points signaling at it. */
export function useLocalMode() {
  const state = useSyncExternalStore(subscribeLocalMode, getLocalModeState);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | undefined>();

  const setEnabled = useCallback(async (enable: boolean) => {
    setBusy(true);
    setError(undefined);
    try {
      if (enable) {
        await startAndPoint();
      } else {
        await stopLanRelay();
        resetLocalModeState();
        getSignalingClient().setUrl(resolveSignalingUrl({ localMode: false, location }));
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }, []);

  /**
   * The relay stops when its room drops, so a new room needs a fresh one
   * (possibly on a new port). Call before creating a room in local mode.
   */
  const ensureRelay = useCallback(async (): Promise<boolean> => {
    if (!getLocalModeState().enabled) return true;
    try {
      await startAndPoint();
      setError(undefined);
      return true;
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      return false;
    }
  }, []);

  return { ...state, busy, error, setEnabled, ensureRelay };
}
