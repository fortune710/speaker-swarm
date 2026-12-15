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

async function invoke<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  const { invoke: tauriInvoke } = await import("@tauri-apps/api/core");
  return tauriInvoke<T>(cmd, args);
}

export const startLanRelay = (): Promise<RelayInfo> => invoke<RelayInfo>("lan_relay_start");
export const stopLanRelay = (): Promise<void> => invoke<void>("lan_relay_stop");
export const getLanRooms = (): Promise<LanRoomInfo[]> => invoke<LanRoomInfo[]>("lan_rooms");

export const getLanRelayStatus = (): Promise<RelayInfo | null> => invoke<RelayInfo | null>("lan_relay_status");

/** What the operating system is playing right now (read-only). */
export interface NowPlayingInfo {
  title: string;
  artist: string;
  album: string;
  /** A `data:` URL or an `https:` URL. */
  artwork: string | null;
  playing: boolean;
  sourceApp: string | null;
}

export const getNowPlaying = (): Promise<NowPlayingInfo | null> =>
  invoke<NowPlayingInfo | null>("nowplaying_get");

/** The app reads the OS only while this is true (macOS asks for permission on first read). */
export const setNowPlayingActive = (active: boolean): Promise<void> =>
  invoke<void>("nowplaying_set_active", { active });

export async function onNowPlayingChanged(cb: (n: NowPlayingInfo | null) => void): Promise<() => void> {
  const { listen } = await import("@tauri-apps/api/event");
  return listen<NowPlayingInfo | null>("nowplaying://changed", (e) => cb(e.payload));
}
