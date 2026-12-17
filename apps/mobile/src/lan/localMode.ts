import { NetworkGuard } from "./networkGuard";

const KEY = "swarm.localOnly";

export interface KeyValueStorage {
  get(key: string): Promise<string | null>;
  set(key: string, value: string): Promise<void>;
}

/** The "local network only" choice: persisted, observable, and the source of the network guard. */
export function createLocalMode(storage: KeyValueStorage) {
  let on = false;
  const listeners = new Set<(on: boolean) => void>();
  return {
    get: () => on,
    guard: (): NetworkGuard => (on ? NetworkGuard.localOnly() : NetworkGuard.unrestricted()),
    subscribe(l: (on: boolean) => void): () => void {
      listeners.add(l);
      return () => void listeners.delete(l);
    },
    async load(): Promise<void> {
      try {
        on = (await storage.get(KEY)) === "1";
      } catch {
        // keep the default
      }
    },
    async set(next: boolean): Promise<void> {
      if (next === on) return;
      on = next;
      for (const l of [...listeners]) l(on);
      try {
        await storage.set(KEY, next ? "1" : "0");
      } catch {
        // the choice still applies for this session
      }
    },
  };
}
