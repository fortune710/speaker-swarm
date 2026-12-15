import type {
  LoadOptions,
  LockScreenMetadata,
  PlayerBackend,
  PlayerStatus,
} from "./PlayerBackend";

export type StatusListener = (status: PlayerStatus, playIntended: boolean) => void;
export type ErrorListener = (error: Error) => void;

function sameStatus(a: PlayerStatus | null, b: PlayerStatus): boolean {
  return (
    a !== null &&
    a.playing === b.playing &&
    a.isLoaded === b.isLoaded &&
    a.isBuffering === b.isBuffering &&
    a.positionMs === b.positionMs &&
    a.durationMs === b.durationMs &&
    a.didJustFinish === b.didJustFinish &&
    a.mediaServicesDidReset === b.mediaServicesDidReset &&
    a.error === b.error
  );
}

function toError(e: unknown): Error {
  return e instanceof Error ? e : new Error(String(e));
}

/**
 * The player the rest of the app uses. It wraps a `PlayerBackend` handed to
 * the constructor: swapping audio engines only means passing a different
 * backend class. Everything engine-independent lives here: play/pause intent
 * (so interruption detection can tell our calls from the OS's), status
 * de-duplication, seek clamping, error containment and safe disposal.
 */
export class PlayerPort {
  private intended = false;
  private disposed = false;
  private lastStatus: PlayerStatus | null = null;
  private statusListeners = new Set<StatusListener>();
  private errorListeners = new Set<ErrorListener>();
  private offBackend: () => void;

  constructor(private readonly backend: PlayerBackend) {
    this.offBackend = backend.onStatus((status) => this.handleStatus(status));
  }

  /** True when the app last asked the player to play (as opposed to the OS pausing it). */
  get isPlayIntended(): boolean {
    return this.intended;
  }

  /** The most recent (de-duplicated) status the backend reported. */
  getStatus(): PlayerStatus | null {
    return this.lastStatus;
  }

  get isDisposed(): boolean {
    return this.disposed;
  }

  async load(url: string, options?: LoadOptions): Promise<boolean> {
    if (this.disposed) return false;
    try {
      await this.backend.load(url, options);
      return true;
    } catch (e) {
      this.emitError(toError(e));
      return false;
    }
  }

  play(): void {
    if (this.disposed) return;
    this.intended = true;
    this.guard(() => this.backend.play());
  }

  pause(): void {
    if (this.disposed) return;
    this.intended = false;
    this.guard(() => this.backend.pause());
  }

  async seekToMs(ms: number): Promise<void> {
    if (this.disposed || !Number.isFinite(ms)) return;
    const duration = this.backend.getDurationMs();
    let target = Math.max(0, ms);
    if (duration > 0) target = Math.min(target, duration);
    try {
      await this.backend.seekToMs(target);
    } catch (e) {
      this.emitError(toError(e));
    }
  }

  setRate(rate: number): void {
    if (this.disposed) return;
    this.guard(() => this.backend.setRate(rate));
  }

  getRate(): number {
    return this.disposed ? 1 : this.backend.getRate();
  }

  getPositionMs(): number {
    return this.disposed ? 0 : this.backend.getPositionMs();
  }

  getOutputLatencyMs(): number | null {
    return this.disposed ? null : this.backend.getOutputLatencyMs();
  }

  setLockScreen(metadata: LockScreenMetadata | null): void {
    if (this.disposed) return;
    this.guard(() => this.backend.setLockScreen(metadata));
  }

  onStatus(listener: StatusListener): () => void {
    this.statusListeners.add(listener);
    return () => this.statusListeners.delete(listener);
  }

  onError(listener: ErrorListener): () => void {
    this.errorListeners.add(listener);
    return () => this.errorListeners.delete(listener);
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.intended = false;
    this.offBackend();
    this.statusListeners.clear();
    this.guard(() => this.backend.dispose());
    this.errorListeners.clear();
  }

  private handleStatus(status: PlayerStatus): void {
    if (this.disposed) return;
    if (status.error) this.emitError(new Error(status.error));
    if (sameStatus(this.lastStatus, status)) return;
    this.lastStatus = status;
    for (const l of [...this.statusListeners]) l(status, this.intended);
  }

  private guard(fn: () => void): void {
    try {
      fn();
    } catch (e) {
      this.emitError(toError(e));
    }
  }

  private emitError(error: Error): void {
    for (const l of [...this.errorListeners]) l(error);
  }
}
