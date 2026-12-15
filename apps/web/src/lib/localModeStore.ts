/** In-memory local-mode state. Not persisted: the relay does not survive an app restart. */
export interface LocalModeState {
  enabled: boolean;
  relayOrigin?: string;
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
