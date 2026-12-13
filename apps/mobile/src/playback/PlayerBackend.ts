/** Raw status an audio engine reports. Times are milliseconds. */
export interface PlayerStatus {
  playing: boolean;
  isLoaded: boolean;
  isBuffering: boolean;
  positionMs: number;
  durationMs: number;
  didJustFinish: boolean;
  /** iOS media services were reset: session and players must be rebuilt/resynced. */
  mediaServicesDidReset?: boolean;
  error?: string;
}

export interface LoadOptions {
  /** Fully download before reporting loaded (sync needs deterministic seeks). */
  downloadFirst?: boolean;
  /** Keep the OS audio session active while paused (stay alive in background). */
  keepAudioSessionActive?: boolean;
  /** Status event cadence in ms. */
  updateIntervalMs?: number;
}

export interface LockScreenMetadata {
  title: string;
  artist?: string;
  isLiveStream?: boolean;
}

/**
 * The capability set every audio engine implements. `PlayerPort` takes one in
 * its constructor, so swapping engines means passing a different class.
 */
export interface PlayerBackend {
  load(url: string, options?: LoadOptions): Promise<void>;
  play(): void;
  pause(): void;
  seekToMs(ms: number): Promise<void>;
  setRate(rate: number): void;
  getRate(): number;
  getPositionMs(): number;
  getDurationMs(): number;
  /** Output latency in ms, or null when the platform cannot report it. */
  getOutputLatencyMs(): number | null;
  setLockScreen(metadata: LockScreenMetadata | null): void;
  /** Subscribe to status updates; returns an unsubscribe function. */
  onStatus(listener: (status: PlayerStatus) => void): () => void;
  dispose(): void;
}

/** A backend class: constructed with options, exposing the PlayerBackend methods. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type PlayerBackendClass<O = any> = new (options?: O) => PlayerBackend;
