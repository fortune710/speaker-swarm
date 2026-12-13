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
        const { origin } = await startLanRelay();
        setLocalModeState({ enabled: true, relayOrigin: origin });
        getSignalingClient().setUrl(
          resolveSignalingUrl({ localMode: true, relayOrigin: origin, location }),
        );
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

  return { ...state, busy, error, setEnabled };
}
