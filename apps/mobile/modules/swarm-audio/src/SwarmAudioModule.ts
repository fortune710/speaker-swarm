import { NativeModule, requireNativeModule } from "expo";

import type { AudioRouteInfo, NowPlaying, SwarmAudioEvents } from "./SwarmAudio.types";

/** `addListener` payload typing: each event name maps to a one-argument handler. */
type SwarmAudioNativeEvents = {
  [K in keyof SwarmAudioEvents]: (payload: SwarmAudioEvents[K]) => void;
};

declare class SwarmAudioModule extends NativeModule<SwarmAudioNativeEvents> {
  /** Output latency reported for the current route, or null where the OS has no such API. */
  getOutputLatencyMs(): number | null;
  getRouteInfo(): AudioRouteInfo;
  /** Android only: hold a partial wake lock and a Wi-Fi lock. Idempotent. */
  acquireSyncLocks(): void;
  /** Android only: whether the app is exempt from battery optimization. */
  isIgnoringBatteryOptimizations(): boolean;
  /** Android only: release the locks taken by `acquireSyncLocks`. */
  releaseSyncLocks(): void;

  // Low-latency player (P3-05). Absent on a binary built before the engine existed.
  playerLoad?(url: string, downloadFirst: boolean, keepSession: boolean): Promise<void>;
  playerPlay?(): void;
  playerPause?(): void;
  playerSeek?(ms: number): Promise<void>;
  playerSetRate?(rate: number): void;
  playerPosition?(): number;
  playerDuration?(): number;
  playerLatency?(): number | null;
  playerUnderruns?(): number;
  playerPushPcm?(bytes: Uint8Array, hostTimeMs: number): void;
  playerDispose?(): void;

  // Raw microphone for chirp calibration (P3-06). Absent on older binaries.
  micStart?(): Promise<{ sampleRate: number; constraintsHonored: boolean }>;
  micStop?(): void;
  /** Milliseconds on the same monotonic clock the `micChunk` times use. */
  micNowMs?(): number;

  // Bluetooth LE discovery (P3-08). Absent on older binaries.
  bleState?(): string;
  bleScanStart?(): void;
  bleScanStop?(): void;
  bleAdvertiseStart?(serviceUuid: string): void;
  bleAdvertiseStop?(): void;

  // Bluetooth LE data link (ADR 0005). Absent on older binaries.
  /** Find the Bluetooth-mode room with this code, connect and open its channel (L2CAP, else GATT). */
  bleLinkOpen?(code: string): void;
  /** One encoded frame, base64; the native side splits it across the MTU. */
  bleLinkWrite?(base64: string): void;
  bleLinkClose?(): void;

  // LAN discovery and local-only mode (P3-10). Absent on older binaries.
  lanBrowseStart?(): void;
  lanBrowseStop?(): void;
  lanAdvertiseStart?(code: string, port: number, txt: Record<string, string>): void;
  lanAdvertiseStop?(): void;
  lanPin?(host: string, port: number, fingerprint: string): Promise<void>;

  // Host mode (P3-11): system audio capture and now-playing. Absent on older binaries.
  captureSupported?(): boolean;
  captureStart?(): Promise<void>;
  captureStop?(): Promise<void>;
  captureNowMs?(): number;
  nowPlayingCurrent?(): Promise<NowPlaying | null>;
  nowPlayingControl?(control: string): Promise<boolean>;
  nowPlayingAccessGranted?(): boolean;
  nowPlayingOpenAccessSettings?(): void;
}

export default requireNativeModule<SwarmAudioModule>("SwarmAudio");
