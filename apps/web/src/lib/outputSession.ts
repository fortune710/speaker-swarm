/**
 * One run of "play to these Bluetooth speakers". Keeps the desktop app, the room and the
 * ownership flag in step, and cleans up fully when anything goes wrong.
 */
export interface OutputDeps {
  start(ids: string[], playoutMs: number): Promise<void>;
  stop(): Promise<void>;
  setOffset(id: string, ms: number): Promise<void>;
  /** Tell the room about the speakers. May throw when the connection is down. */
  announce(ids: string[]): void;
  withdraw(ids: string[]): void;
  /** Publish which speakers this window owns (calibration reads it). */
  setOwned(ids: string[]): void;
}

export class OutputSession {
  private ids: string[] = [];
  private isRunning = false;
  private disposed = false;
  /** Operations run one at a time, so a late stop cannot hit a newer start. */
  private chain: Promise<unknown> = Promise.resolve();

  constructor(private readonly deps: OutputDeps) {}

  get running(): boolean {
    return this.isRunning;
  }

  get playing(): readonly string[] {
    return this.ids;
  }

  private enqueue<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.chain.then(fn, fn);
    this.chain = run.catch(() => undefined);
    return run;
  }

  private ignoring(fn: () => void): void {
    try {
      fn();
    } catch {
      // The room connection may be down; local state must still be right.
    }
  }

  /** Stop the app's streams and clear every trace of this session. */
  private async teardown(): Promise<void> {
    const ids = this.ids;
    try {
      await this.deps.stop();
    } finally {
      this.isRunning = false;
      this.ids = [];
      if (ids.length > 0) this.ignoring(() => this.deps.withdraw(ids));
      this.deps.setOwned([]);
    }
  }

  start(ids: string[], offsets: Readonly<Record<string, number>>, playoutMs: number): Promise<void> {
    return this.enqueue(async () => {
      if (this.disposed) return;
      if (this.isRunning) await this.teardown();
      let started = false;
      try {
        await this.deps.start(ids, playoutMs);
        started = true;
        for (const id of ids) await this.deps.setOffset(id, offsets[id] ?? 0);
      } catch (e) {
        if (started) await this.deps.stop().catch(() => undefined);
        throw e;
      }
      if (this.disposed) {
        await this.deps.stop().catch(() => undefined);
        return;
      }
      this.ids = [...ids];
      this.isRunning = true;
      this.deps.setOwned(this.ids);
      this.ignoring(() => this.deps.announce(this.ids));
    });
  }

  stop(): Promise<void> {
    return this.enqueue(async () => {
      if (!this.isRunning) {
        await this.deps.stop().catch(() => undefined);
        return;
      }
      await this.teardown();
    });
  }

  /** Change the delay while playing. Rejects (and changes nothing) if the app refuses it. */
  async setOffset(id: string, ms: number): Promise<void> {
    if (!this.isRunning) return;
    await this.deps.setOffset(id, ms);
  }

  /** Restart at a new playout delay, keeping the speakers and their offsets. */
  setPlayout(playoutMs: number, offsets: Readonly<Record<string, number>>): Promise<void> {
    return this.enqueue(async () => {
      if (!this.isRunning || this.disposed) return;
      const ids = [...this.ids];
      await this.deps.start(ids, playoutMs);
      try {
        for (const id of ids) await this.deps.setOffset(id, offsets[id] ?? 0);
      } finally {
        // A restart builds fresh streams at default settings; publishing ownership again makes
        // the room's mute / level / surround state be applied to them, even if an offset was refused.
        this.deps.setOwned(ids);
      }
    });
  }

  /** The owner went away: stop whatever is running or still starting, never publish after this. */
  dispose(): void {
    this.disposed = true;
    void this.enqueue(async () => {
      if (this.isRunning) await this.teardown();
    }).catch(() => undefined);
  }

  /** Re-announce after the room connection comes back. */
  reannounce(): void {
    if (!this.isRunning) return;
    this.ignoring(() => this.deps.announce(this.ids));
  }
}
