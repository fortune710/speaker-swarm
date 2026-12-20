export interface AudioOutput {
  /** Human-readable device name, e.g. "Speaker" or "JBL Flip 6". */
  name: string;
  /** iOS: AVAudioSession port type. Android: AudioDeviceInfo type id. */
  type: string;
}

export interface AudioRouteInfo {
  platform: "ios" | "android";
  outputs: AudioOutput[];
}

/** A block of raw (unprocessed) microphone samples, for chirp calibration only (P3-06). */
export interface MicChunk {
  samples: Float32Array;
  /** Native audio-clock time of the first sample, mapped to host time by the caller. */
  hostTimeMs: number;
}

/** One 20 ms, 48 kHz stereo frame of captured system audio as PCM16, same as desktop (P3-11). */
export interface CaptureFrame {
  bytes: Uint8Array;
  hostTimeMs: number;
}

/** What the OS is playing. Same shape as desktop's `swarm-nowplaying` (P3-11). */
export interface NowPlaying {
  title: string;
  artist: string;
  album: string;
  /** A bounded `data:` URL or an `https:` URL; null when the player has none. */
  artwork: string | null;
  playing: boolean;
  sourceApp: string | null;
}

export interface EngineError {
  message: string;
}

/** Status the native player engine reports. Times are milliseconds. */
export interface NativePlayerStatus {
  playing: boolean;
  isLoaded: boolean;
  isBuffering: boolean;
  positionMs: number;
  durationMs: number;
  didJustFinish: boolean;
  /** Buffer underruns (xruns) since the player was created. */
  underruns: number;
  error?: string;
}

export interface NativePlayerLoadOptions {
  downloadFirst?: boolean;
  keepAudioSessionActive?: boolean;
}

/**
 * The low-latency engine (AVAudioEngine on iOS, AudioTrack on Android). Both platforms
 * and the test fake implement exactly this; `NativeBackend` adapts it to `PlayerBackend`.
 */
export interface NativePlayerApi {
  load(url: string, options?: NativePlayerLoadOptions): Promise<void>;
  play(): void;
  pause(): void;
  seekToMs(ms: number): Promise<void>;
  setRate(rate: number): void;
  getPositionMs(): number;
  getDurationMs(): number;
  getOutputLatencyMs(): number | null;
  getUnderrunCount(): number;
  /** Queue decoded 48 kHz stereo PCM16 for live playout at `hostTimeMs` (host clock). */
  pushPcm(bytes: Uint8Array, hostTimeMs: number): void;
  onStatus(listener: (status: NativePlayerStatus) => void): () => void;
  dispose(): void;
}

/** Events the native module emits, keyed by name, with their payloads. */
export interface SwarmAudioEvents {
  routeChanged: AudioRouteInfo;
  micChunk: MicChunk;
  captureFrame: CaptureFrame;
  nowPlayingChanged: NowPlaying | null;
  engineError: EngineError;
  playerStatus: NativePlayerStatus;
  bleSighting: { uuid: string; rssi: number };
  bleLinkOpen: Record<string, never>;
  /** A chunk of the Bluetooth link's byte stream, base64. */
  bleLinkData: { data: string };
  bleLinkClose: { reason?: string };
  lanFound: { fullname: string; host: string; port: number; txt: Record<string, string> };
  lanLost: { fullname: string };
  /** A 20 ms PCM16 stereo capture frame, base64 (events cannot carry binary). */
  captureData: { data: string; hostTimeMs: number };
  captureState: { state: string };
  captureWarning: { message: string };
  captureError: { message: string };
}

export type SwarmAudioEventName = keyof SwarmAudioEvents;

/** The calls the app makes into the native module (the fake implements the same set). */
export interface SwarmAudioApi {
  /** Output latency reported for the current route, or null where the OS has no such API. */
  getOutputLatencyMs(): number | null;
  getRouteInfo(): AudioRouteInfo;
  /** Android only: hold a partial wake lock and a Wi-Fi lock. Idempotent. */
  acquireSyncLocks(): void;
  /** Android only: release the locks taken by `acquireSyncLocks`. */
  releaseSyncLocks(): void;
  /** Android only: whether the app is exempt from battery optimization. */
  isIgnoringBatteryOptimizations(): boolean;
}
