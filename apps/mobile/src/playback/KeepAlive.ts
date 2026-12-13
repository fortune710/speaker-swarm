import type { Timers } from "./timers";

export interface KeepAliveOptions {
  timers: Timers;
  now: () => number;
  /** Silence longer than this means the connection is dead even if the socket looks open. */
  silenceMs?: number;
  checkEveryMs?: number;
  onStale: () => void;
}

/**
 * Watchdog for a backgrounded phone: the server pings every 15 s, so 20 s of
 * silence while joined means the socket died quietly (Wi-Fi sleep, NAT drop)
 * and must be replaced, rejoining with the resume token.
 */
export class KeepAlive {
  private lastHeard = 0;
  private cancel: (() => void) | null = null;
  private readonly silenceMs: number;
  private readonly checkEveryMs: number;

  constructor(private readonly opts: KeepAliveOptions) {
    this.silenceMs = opts.silenceMs ?? 20_000;
    this.checkEveryMs = opts.checkEveryMs ?? 5_000;
  }

  start(): void {
    if (this.cancel) return;
    this.lastHeard = this.opts.now();
    this.cancel = this.opts.timers.every(() => this.check(), this.checkEveryMs);
  }

  /** Call for every message received from the server. */
  touch(): void {
    this.lastHeard = this.opts.now();
  }

  stop(): void {
    this.cancel?.();
    this.cancel = null;
  }

  private check(): void {
    const now = this.opts.now();
    if (now - this.lastHeard < this.silenceMs) return;
    this.lastHeard = now; // give the replacement connection a full window
    this.opts.onStale();
  }
}
