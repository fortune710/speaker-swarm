import { type AudioPlayer, createAudioPlayer } from "expo-audio";

import type {
  LoadOptions,
  LockScreenMetadata,
  PlayerBackend,
  PlayerStatus,
} from "./PlayerBackend";

export interface ExpoAudioBackendOptions {
  /** Output latency source (the swarm-audio native module in the app). */
  latencyProvider?: () => number | null;
  /** How long `load` waits for the player to report loaded. */
  loadTimeoutMs?: number;
}

const DEFAULT_UPDATE_INTERVAL_MS = 100;
const DEFAULT_LOAD_TIMEOUT_MS = 15_000;

type RawStatus = {
  currentTime: number;
  duration: number;
  playing: boolean;
  isLoaded: boolean;
  isBuffering: boolean;
  didJustFinish: boolean;
  mediaServicesDidReset?: boolean;
  error?: string;
};

/** PlayerBackend on top of expo-audio's imperative `createAudioPlayer`. */
export class ExpoAudioBackend implements PlayerBackend {
  private player: AudioPlayer | null = null;
  private offPlayer: (() => void) | null = null;
  private listeners = new Set<(s: PlayerStatus) => void>();
  private rate = 1;
  private disposed = false;
  private readonly latencyProvider: () => number | null;
  private readonly loadTimeoutMs: number;

  constructor(options: ExpoAudioBackendOptions = {}) {
    this.latencyProvider = options.latencyProvider ?? (() => null);
    this.loadTimeoutMs = options.loadTimeoutMs ?? DEFAULT_LOAD_TIMEOUT_MS;
  }

  load(url: string, options: LoadOptions = {}): Promise<void> {
    this.releasePlayer();
    const player = createAudioPlayer(url, {
      updateInterval: options.updateIntervalMs ?? DEFAULT_UPDATE_INTERVAL_MS,
      downloadFirst: options.downloadFirst ?? false,
      keepAudioSessionActive: options.keepAudioSessionActive ?? true,
    });
    this.player = player;
    this.rate = 1;

    return new Promise<void>((resolve, reject) => {
      let settled = false;
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        reject(new Error(`Audio load timed out after ${this.loadTimeoutMs} ms`));
      }, this.loadTimeoutMs);

      const sub = player.addListener("playbackStatusUpdate", (raw) => {
        const status = this.convert(raw as unknown as RawStatus);
        for (const l of [...this.listeners]) l(status);
        if (settled) return;
        if (status.error) {
          settled = true;
          clearTimeout(timer);
          reject(new Error(status.error));
        } else if (status.isLoaded) {
          settled = true;
          clearTimeout(timer);
          resolve();
        }
      });
      this.offPlayer = () => sub.remove();
    });
  }

  play(): void {
    this.player?.play();
  }

  pause(): void {
    this.player?.pause();
  }

  async seekToMs(ms: number): Promise<void> {
    // Zero tolerance so the player lands on the exact frame instead of a nearby keyframe.
    await this.player?.seekTo(ms / 1000, 0, 0);
  }

  setRate(rate: number): void {
    if (!this.player) return;
    this.player.setPlaybackRate(rate);
    this.rate = rate;
  }

  getRate(): number {
    return this.rate;
  }

  getPositionMs(): number {
    return this.player ? this.player.currentTime * 1000 : 0;
  }

  getDurationMs(): number {
    return this.player ? this.player.duration * 1000 : 0;
  }

  getOutputLatencyMs(): number | null {
    return this.latencyProvider();
  }

  setLockScreen(metadata: LockScreenMetadata | null): void {
    if (!this.player) return;
    if (metadata === null) {
      this.player.clearLockScreenControls();
      return;
    }
    const { isLiveStream, ...info } = metadata;
    this.player.setActiveForLockScreen(true, info, { isLiveStream: isLiveStream ?? false });
  }

  onStatus(listener: (status: PlayerStatus) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.releasePlayer();
    this.listeners.clear();
  }

  private releasePlayer(): void {
    const player = this.player;
    this.offPlayer?.();
    this.offPlayer = null;
    this.player = null;
    if (!player) return;
    try {
      player.clearLockScreenControls();
    } catch {
      // not active for lock screen
    }
    player.remove();
  }

  private convert(raw: RawStatus): PlayerStatus {
    return {
      playing: raw.playing,
      isLoaded: raw.isLoaded,
      isBuffering: raw.isBuffering,
      positionMs: raw.currentTime * 1000,
      durationMs: raw.duration * 1000,
      didJustFinish: raw.didJustFinish,
      mediaServicesDidReset: raw.mediaServicesDidReset,
      error: raw.error,
    };
  }
}
