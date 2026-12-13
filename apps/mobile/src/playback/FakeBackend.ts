import type {
  LoadOptions,
  LockScreenMetadata,
  PlayerBackend,
  PlayerStatus,
} from "./PlayerBackend";

export type FakeCall = { method: string; args: unknown[] };

/** In-memory engine for tests: records calls, lets tests drive status. */
export class FakeBackend implements PlayerBackend {
  calls: FakeCall[] = [];
  playing = false;
  loaded = false;
  buffering = false;
  positionMs = 0;
  durationMs = 60_000;
  rate = 1;
  latencyMs: number | null = 0;
  lockScreen: LockScreenMetadata | null = null;
  disposed = 0;
  failNext: { method: string; error: Error } | null = null;
  private listeners = new Set<(s: PlayerStatus) => void>();

  private record(method: string, ...args: unknown[]): void {
    this.calls.push({ method, args });
    if (this.failNext?.method === method) {
      const { error } = this.failNext;
      this.failNext = null;
      throw error;
    }
  }

  callsOf(method: string): FakeCall[] {
    return this.calls.filter((c) => c.method === method);
  }

  status(overrides: Partial<PlayerStatus> = {}): PlayerStatus {
    return {
      playing: this.playing,
      isLoaded: this.loaded,
      isBuffering: this.buffering,
      positionMs: this.positionMs,
      durationMs: this.durationMs,
      didJustFinish: false,
      ...overrides,
    };
  }

  /** Test hook: push a status as the engine would (e.g. a system interruption). */
  emit(overrides: Partial<PlayerStatus> = {}): void {
    const status = this.status(overrides);
    for (const l of [...this.listeners]) l(status);
  }

  async load(url: string, options?: LoadOptions): Promise<void> {
    this.record("load", url, options);
    this.loaded = true;
    this.emit();
  }

  play(): void {
    this.record("play");
    this.playing = true;
    this.emit();
  }

  pause(): void {
    this.record("pause");
    this.playing = false;
    this.emit();
  }

  async seekToMs(ms: number): Promise<void> {
    this.record("seekToMs", ms);
    this.positionMs = ms;
    this.emit();
  }

  setRate(rate: number): void {
    this.record("setRate", rate);
    this.rate = rate;
  }

  getRate(): number {
    return this.rate;
  }

  getPositionMs(): number {
    return this.positionMs;
  }

  getDurationMs(): number {
    return this.durationMs;
  }

  getOutputLatencyMs(): number | null {
    return this.latencyMs;
  }

  setLockScreen(metadata: LockScreenMetadata | null): void {
    this.record("setLockScreen", metadata);
    this.lockScreen = metadata;
  }

  onStatus(listener: (status: PlayerStatus) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  dispose(): void {
    if (this.disposed === 0) this.record("dispose");
    this.disposed++;
    this.playing = false;
    this.listeners.clear();
  }
}
