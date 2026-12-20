import { useCallback, useState, useSyncExternalStore } from "react";
import { resolveSignalingUrl } from "../lib/localMode";
import {
  getLocalModeState,
  loadLocalMode,
  resetLocalModeState,
  saveLocalMode,
  setLocalModeState,
  subscribeLocalMode,
} from "../lib/localModeStore";
import { isTauriRuntime, type TauriGlobalLike } from "../lib/tauri";
import { getLanRelayStatus, startLanRelay, stopLanRelay } from "../lib/tauriBridge";
import { getSignalingClient } from "../signaling/SignalingClient";

/** Start (or reuse) the relay; QR links use its LAN origin, signaling its loopback one. */
async function startAndPoint(mode: "lan" | "bluetooth" = "lan"): Promise<void> {
  const { origin, hostOrigin } = await startLanRelay();
  setLocalModeState({ enabled: true, relayOrigin: origin, mode });
  saveLocalMode(mode);
  getSignalingClient().setUrl(resolveSignalingUrl({ localMode: true, relayOrigin: hostOrigin, location }));
}

/**
 * Mode changes run one at a time. Creating a room waits for the one in flight,
 * so a room can never be created on the cloud while the switch to the relay is
 * still starting (the switch would later close that room's socket).
 */
let transition: Promise<unknown> = Promise.resolve();

function enqueue<T>(job: () => Promise<T>): Promise<T> {
  const run = transition.then(job, job);
  transition = run.catch(() => undefined);
  return run;
}

let restored: Promise<void> | null = null;

/**
 * After a webview reload the relay (and its room) keeps running in the Rust
 * process, but this module starts with local mode off. Re-read the relay's
 * status and point signaling back at it, once, before anything connects.
 */
export function localModeReady(): Promise<void> {
  restored ??= (async () => {
    if (!isTauriRuntime(globalThis as TauriGlobalLike)) return;
    try {
      const info = await getLanRelayStatus();
      if (info) {
        setLocalModeState({ enabled: true, relayOrigin: info.origin, mode: loadLocalMode() });
        getSignalingClient().setUrl(
          resolveSignalingUrl({ localMode: true, relayOrigin: info.hostOrigin, location }),
        );
      }
    } catch {
      // No relay to restore: stay on the default endpoint.
    }
  })();
  return restored;
}

/** Turns the embedded LAN relay on/off and points signaling at it. */
export function useLocalMode() {
  const state = useSyncExternalStore(subscribeLocalMode, getLocalModeState);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | undefined>();

  const setEnabled = useCallback(async (enable: boolean, mode: "lan" | "bluetooth" = "lan") => {
    setBusy(true);
    setError(undefined);
    try {
      await enqueue(async () => {
        await localModeReady();
        if (enable) {
          await startAndPoint(mode);
        } else {
          await stopLanRelay();
          resetLocalModeState();
          saveLocalMode(null);
          getSignalingClient().setUrl(resolveSignalingUrl({ localMode: false, location }));
        }
      });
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
    try {
      return await enqueue(async () => {
        await localModeReady();
        const cur = getLocalModeState();
        if (!cur.enabled) return true;
        await startAndPoint(cur.mode ?? "lan");
        setError(undefined);
        return true;
      });
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      return false;
    }
  }, []);

  return { ...state, busy, error, setEnabled, ensureRelay };
}
