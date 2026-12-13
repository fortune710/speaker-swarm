/**
 * Thin wrapper over Tauri's `invoke`. The API is imported lazily so the web
 * build never loads it outside the desktop app.
 */
export interface RelayInfo {
  /** e.g. `https://192.168.1.20:8443` */
  origin: string;
}

async function invoke<T>(cmd: string): Promise<T> {
  const { invoke: tauriInvoke } = await import("@tauri-apps/api/core");
  return tauriInvoke<T>(cmd);
}

export const startLanRelay = (): Promise<RelayInfo> => invoke<RelayInfo>("lan_relay_start");
export const stopLanRelay = (): Promise<void> => invoke<void>("lan_relay_stop");
