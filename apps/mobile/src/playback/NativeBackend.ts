import type { NativePlayerApi, NativePlayerStatus } from "../../modules/swarm-audio/src/SwarmAudio.types";
import type {
  LoadOptions,
  LockScreenMetadata,
  PlayerBackend,
  PlayerStatus,
} from "./PlayerBackend";

export interface NativeBackendOptions {
  native: NativePlayerApi;
}

/** Slew limits from the drift controller; anything beyond is a bug, not a correction. */
const MIN_RATE = 0.999;
const MAX_RATE = 1.001;

/**
 * PlayerBackend over the low-latency native engine (AVAudioEngine / AudioTrack). Thin on
 * purpose: scheduling, drift control and sync stay in the TS layers above it.
 */
export class NativeBackend implements PlayerBackend {
  private readonly native: NativePlayerApi;
  private listeners = new Set<(s: PlayerStatus) => void>();
  private offNative: (() => void) | null;
  private rate = 1;
  private disposed = false;

  constructor(options: NativeBackendOptions) {
    this.native = options.native;
    this.offNative = this.native.onStatus((s) => this.dispatch(s));
  }

  async load(url: string, options: LoadOptions = {}): Promise<void> {
    if (this.disposed) throw new Error("NativeBackend disposed");
    this.rate = 1;
    await this.native.load(url, {
      downloadFirst: options.downloadFirst,
      keepAudioSessionActive: options.keepAudioSessionActive,
    });
  }

  play(): void {
    if (!this.disposed) this.native.play();
  }

  pause(): void {
    if (!this.disposed) this.native.pause();
  }

  async seekToMs(ms: number): Promise<void> {
    if (!this.disposed) await this.native.seekToMs(ms);
  }

  setRate(rate: number): void {
    if (this.disposed) return;
    this.native.setRate(Math.min(MAX_RATE, Math.max(MIN_RATE, rate)));
    this.rate = rate;
  }

  getRate(): number {
    return this.rate;
  }

  getPositionMs(): number {
    return this.disposed ? 0 : this.native.getPositionMs();
  }

  getDurationMs(): number {
    return this.disposed ? 0 : this.native.getDurationMs();
  }

  getOutputLatencyMs(): number | null {
    return this.disposed ? null : this.native.getOutputLatencyMs();
  }

  getUnderrunCount(): number {
    return this.disposed ? 0 : this.native.getUnderrunCount();
  }

  /** Live stream playout: a decoded 48 kHz stereo PCM16 frame due at `hostTimeMs`. */
  pushLiveFrame(pcm: Uint8Array, hostTimeMs: number): void {
    if (!this.disposed) this.native.pushPcm(pcm, hostTimeMs);
  }

  setLockScreen(_metadata: LockScreenMetadata | null): void {
    // The OS media session (lock screen, now-playing) stays with expo-audio's session;
    // the native engine only renders audio.
  }

  onStatus(listener: (status: PlayerStatus) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.offNative?.();
    this.offNative = null;
    this.listeners.clear();
    this.native.dispose();
  }

  private dispatch(s: NativePlayerStatus): void {
    const status: PlayerStatus = {
      playing: s.playing,
      isLoaded: s.isLoaded,
      isBuffering: s.isBuffering,
      positionMs: s.positionMs,
      durationMs: s.durationMs,
      didJustFinish: s.didJustFinish,
      error: s.error,
    };
    for (const l of [...this.listeners]) l(status);
  }
}
