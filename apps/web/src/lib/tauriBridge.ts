/**
 * Thin wrapper over Tauri's `invoke`. The API is imported lazily so the web
 * build never loads it outside the desktop app.
 */
export interface RelayInfo {
  /** `https://192.168.1.20:8443`: what phones scan (self-signed cert). */
  origin: string;
  /** `http://127.0.0.1:51234`: the host's own webview signals here. */
  hostOrigin: string;
}

export interface LanRoomInfo {
  name: string;
  code: string;
  host: string;
  port: number;
}

async function invoke<T>(cmd: string): Promise<T> {
  const { invoke: tauriInvoke } = await import("@tauri-apps/api/core");
  return tauriInvoke<T>(cmd);
}

export const startLanRelay = (): Promise<RelayInfo> => invoke<RelayInfo>("lan_relay_start");
export const stopLanRelay = (): Promise<void> => invoke<void>("lan_relay_stop");
export const getLanRooms = (): Promise<LanRoomInfo[]> => invoke<LanRoomInfo[]>("lan_rooms");

export const getLanRelayStatus = (): Promise<RelayInfo | null> => invoke<RelayInfo | null>("lan_relay_status");
