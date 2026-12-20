/** In-memory local-mode state. Not persisted: the relay does not survive an app restart. */
export interface LocalModeState {
  enabled: boolean;
  relayOrigin?: string;
  /** Which offline mode the relay serves. Absent means "lan" (the original behaviour). */
  mode?: "lan" | "bluetooth";
}

const OFF: LocalModeState = { enabled: false };
let state: LocalModeState = OFF;
const listeners = new Set<() => void>();

export function getLocalModeState(): LocalModeState {
  return state;
}

export function setLocalModeState(next: LocalModeState): void {
  state = next;
  for (const l of listeners) l();
}

export function resetLocalModeState(): void {
  setLocalModeState(OFF);
}

export function subscribeLocalMode(l: () => void): () => void {
  listeners.add(l);
  return () => listeners.delete(l);
}

const MODE_KEY = "swarm.localMode";

function storage(): Pick<Storage, "getItem" | "setItem" | "removeItem"> | undefined {
  try {
    return (globalThis as { sessionStorage?: Storage }).sessionStorage;
  } catch {
    return undefined;
  }
}

/**
 * Remember which offline mode the running relay serves. The relay outlives a webview reload but
 * this module does not; without this a reloaded Bluetooth room came back as a LAN room and the
 * Bluetooth link was never started again. Session-scoped, like the relay.
 */
export function saveLocalMode(mode: "lan" | "bluetooth" | null): void {
  try {
    const s = storage();
    if (!s) return;
    if (mode) s.setItem(MODE_KEY, mode);
    else s.removeItem(MODE_KEY);
  } catch {
    // storage unavailable: the mode falls back to "lan" after a reload
  }
}

export function loadLocalMode(): "lan" | "bluetooth" | undefined {
  try {
    const v = storage()?.getItem(MODE_KEY);
    return v === "lan" || v === "bluetooth" ? v : undefined;
  } catch {
    return undefined;
  }
}
