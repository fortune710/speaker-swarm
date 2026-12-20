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

/** Press play/pause, next or previous on the app that is playing. True when a player took it. */
export const nowPlayingControl = (control: "playPause" | "next" | "previous"): Promise<boolean> =>
  invoke<boolean>("nowplaying_control", { control });

export async function onNowPlayingChanged(cb: (n: NowPlayingInfo | null) => void): Promise<() => void> {
  const { listen } = await import("@tauri-apps/api/event");
  return listen<NowPlayingInfo | null>("nowplaying://changed", (e) => cb(e.payload));
}
/** An audio output the desktop app can play to (a Bluetooth speaker, headphones, built-in). */
export interface OutputEndpoint {
  id: string;
  name: string;
  bluetooth: boolean;
  isDefault: boolean;
}

export type OutputEndpointEvent =
  | { kind: "lost"; id: string }
  | { kind: "back"; id: string }
  | { kind: "failed"; id: string; reason: string };

export const listOutputEndpoints = (): Promise<OutputEndpoint[]> =>
  invoke<OutputEndpoint[]>("output_list_endpoints");

export const startOutputs = (ids: string[], playoutDelayMs?: number): Promise<void> =>
  invoke<void>("output_start", { ids, playoutDelayMs });

export const stopOutputs = (): Promise<void> => invoke<void>("output_stop");

/** How late this speaker sounds on its own, in ms; the app feeds it that much earlier. */
export const setOutputOffset = (id: string, offsetMs: number): Promise<void> =>
  invoke<void>("output_set_offset", { id, offsetMs });

/**
 * How loud a speaker plays: `gain` is the broadband level; `low` / `high` are absolute bass and
 * mid/high band gains for Smart Zone Split (omit both for no split). Changes ramp over ~20 ms.
 */
export const setOutputMix = (id: string, gain: number, low?: number, high?: number): Promise<void> =>
  invoke<void>("output_set_mix", { id, gain, low: low ?? null, high: high ?? null });

/** Subscribe to speakers disappearing, returning, or failing. Resolves to an unsubscribe. */
export async function onOutputEndpointEvent(cb: (e: OutputEndpointEvent) => void): Promise<() => void> {
  const { listen } = await import("@tauri-apps/api/event");
  return listen<OutputEndpointEvent>("output://endpoint", (e) => cb(e.payload));
}

export interface ChirpSpecLike {
  f0: number;
  f1: number;
  durationMs: number;
  fadeMs: number;
  amplitude: number;
}

/**
 * Play the calibration chirp through one speaker, `delayMs` from now, with none of the
 * speaker's delay compensation applied (calibration measures the raw delay).
 */
export const playEndpointChirp = (id: string, delayMs: number, spec: ChirpSpecLike): Promise<void> =>
  invoke<void>("output_play_chirp", { id, delayMs, spec });

/** True when this build can host and scan over Bluetooth (false until an OS backend exists). */
export const btBackendSupported = (): Promise<boolean> => invoke<boolean>("bt_backend_supported");

/** Also serve the running LAN room over Bluetooth. Needs the relay to be running. */
export const btLinkStart = (code: string, maxLinks?: number): Promise<void> =>
  invoke<void>("bt_link_start", { code, maxLinks });
export const btLinkStop = (): Promise<void> => invoke<void>("bt_link_stop");

export const nearbyScanStart = (): Promise<void> => invoke<void>("nearby_scan_start");
export const nearbyScanStop = (): Promise<void> => invoke<void>("nearby_scan_stop");
export const nearbyLanRooms = (): Promise<LanRoomInfo[]> => invoke<LanRoomInfo[]>("nearby_lan_rooms");

export async function onNearbyChanged(cb: (payload: unknown) => void): Promise<() => void> {
  const { listen } = await import("@tauri-apps/api/event");
  return listen<unknown>("nearby://changed", (e) => cb(e.payload));
}
