import SwarmAudioModule from "./src/SwarmAudioModule";

import type {
  NativePlayerApi,
  SwarmAudioEventName,
  SwarmAudioEvents,
} from "./src/SwarmAudio.types";

export type {
  AudioOutput,
  AudioRouteInfo,
  CaptureFrame,
  EngineError,
  MicChunk,
  NativePlayerApi,
  NativePlayerLoadOptions,
  NativePlayerStatus,
  NowPlaying,
  SwarmAudioApi,
  SwarmAudioEventName,
  SwarmAudioEvents,
} from "./src/SwarmAudio.types";

/** Subscribe to a native event; returns an unsubscribe function. */
export const onSwarmAudio = <K extends SwarmAudioEventName>(
  event: K,
  listener: (payload: SwarmAudioEvents[K]) => void,
): (() => void) => {
  // TS cannot correlate the generic event name with its handler type through the module's
  // event map, so this is the one cast; callers stay fully typed.
  const subscription = SwarmAudioModule.addListener(event, listener as never);
  return () => subscription.remove();
};

export const getOutputLatencyMs = (): number | null => SwarmAudioModule.getOutputLatencyMs();
export const getRouteInfo = () => SwarmAudioModule.getRouteInfo();

export const syncLocksNative = {
  acquireSyncLocks: (): void => SwarmAudioModule.acquireSyncLocks(),
  releaseSyncLocks: (): void => SwarmAudioModule.releaseSyncLocks(),
};

/** Android only. */
export const isIgnoringBatteryOptimizations = (): boolean =>
  SwarmAudioModule.isIgnoringBatteryOptimizations();

/**
 * The low-latency player, or null when this binary was built without it (older dev client).
 * `createPlayerPort` treats null as "native init failed" and falls back to expo-audio.
 */
export const nativePlayer: NativePlayerApi | null = (() => {
  const m = SwarmAudioModule;
  if (!m.playerLoad || !m.playerPlay || !m.playerPause || !m.playerSeek) return null;
  const need = <T,>(fn: T | undefined): T => {
    if (!fn) throw new Error("native player function missing");
    return fn;
  };
  return {
    load: (url, o) => need(m.playerLoad).call(m, url, o?.downloadFirst ?? false, o?.keepAudioSessionActive ?? true),
    play: () => need(m.playerPlay).call(m),
    pause: () => need(m.playerPause).call(m),
    seekToMs: (ms) => need(m.playerSeek).call(m, ms),
    setRate: (r) => need(m.playerSetRate).call(m, r),
    getPositionMs: () => need(m.playerPosition).call(m),
    getDurationMs: () => need(m.playerDuration).call(m),
    getOutputLatencyMs: () => need(m.playerLatency).call(m),
    getUnderrunCount: () => need(m.playerUnderruns).call(m),
    pushPcm: (b, t) => need(m.playerPushPcm).call(m, b, t),
    onStatus: (l) => onSwarmAudio("playerStatus", l),
    dispose: () => need(m.playerDispose).call(m),
  };
})();

/** Native raw-mic surface plus the clock its chunk times use; null on a binary without it. */
export const nativeMicModule: {
  start(): Promise<{ sampleRate: number; constraintsHonored: boolean }>;
  stop(): void;
  nowMs(): number;
  onChunk(l: (c: { samples: ArrayLike<number>; hostTimeMs: number }) => void): () => void;
} | null =
  SwarmAudioModule.micStart && SwarmAudioModule.micStop && SwarmAudioModule.micNowMs
    ? {
        start: () => SwarmAudioModule.micStart!(),
        stop: () => SwarmAudioModule.micStop!(),
        nowMs: () => SwarmAudioModule.micNowMs!(),
        onChunk: (l) => onSwarmAudio("micChunk", l),
      }
    : null;

/** Native BLE surface; null on a binary built without it. */
export const nativeBle: {
  state(): string;
  scanStart(): void;
  scanStop(): void;
  advertiseStart(serviceUuid: string): void;
  advertiseStop(): void;
  onSighting(l: (s: { uuid: string; rssi: number }) => void): () => void;
} | null =
  SwarmAudioModule.bleState && SwarmAudioModule.bleScanStart
    ? {
        state: () => SwarmAudioModule.bleState!(),
        scanStart: () => SwarmAudioModule.bleScanStart!(),
        scanStop: () => SwarmAudioModule.bleScanStop!(),
        advertiseStart: (u) => SwarmAudioModule.bleAdvertiseStart!(u),
        advertiseStop: () => SwarmAudioModule.bleAdvertiseStop!(),
        onSighting: (l) => onSwarmAudio("bleSighting", l),
      }
    : null;

/** Native LAN discovery and certificate pinning; null on a binary built without it. */
export const nativeLan: {
  browseStart(): void;
  browseStop(): void;
  advertiseStart(code: string, port: number, txt: Record<string, string>): void;
  advertiseStop(): void;
  pin(host: string, port: number, fingerprint: string): Promise<void>;
  onFound(l: (a: { fullname: string; host: string; port: number; txt: Record<string, string> }) => void): () => void;
  onLost(l: (a: { fullname: string }) => void): () => void;
} | null =
  SwarmAudioModule.lanBrowseStart && SwarmAudioModule.lanPin
    ? {
        browseStart: () => SwarmAudioModule.lanBrowseStart!(),
        browseStop: () => SwarmAudioModule.lanBrowseStop!(),
        advertiseStart: (c, p, t) => SwarmAudioModule.lanAdvertiseStart!(c, p, t),
        advertiseStop: () => SwarmAudioModule.lanAdvertiseStop!(),
        pin: (h, p, f) => SwarmAudioModule.lanPin!(h, p, f),
        onFound: (l) => onSwarmAudio("lanFound", l),
        onLost: (l) => onSwarmAudio("lanLost", l),
      }
    : null;
