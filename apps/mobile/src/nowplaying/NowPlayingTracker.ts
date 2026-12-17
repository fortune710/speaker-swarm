import type { NowPlaying } from "../../modules/swarm-audio";
import type { Timers } from "../playback/timers";
import { normalizeNowPlaying } from "./artwork";

export type NowPlayingControl = "playPause" | "next" | "previous";

export interface NowPlayingApi {
  current(): Promise<NowPlaying | null>;
  control(c: NowPlayingControl): Promise<boolean>;
}

const POLL_MS = 2_000;

const same = (a: NowPlaying | null, b: NowPlaying | null) => JSON.stringify(a) === JSON.stringify(b);

/**
 * Change detection for the host footer: asks the OS every 2 s, but only while the host is on
 * system audio, and tells the UI only when something visible changed. Never sent off the device.
 */
export class NowPlayingTracker {
  private last: NowPlaying | null = null;
  private cancel: (() => void) | null = null;
  private gen = 0;

  constructor(
    private readonly o: {
      api: NowPlayingApi;
      timers: Timers;
      onChange: (n: NowPlaying | null) => void;
    },
  ) {}

  latest(): NowPlaying | null {
    return this.last;
  }

  setActive(active: boolean): void {
    if (active === (this.cancel !== null)) return;
    this.gen++;
    if (active) {
      void this.poll(this.gen);
      this.cancel = this.o.timers.every(() => void this.poll(this.gen), POLL_MS);
      return;
    }
    this.cancel?.();
    this.cancel = null;
    this.update(null);
  }

  /** Pass a footer button to the player, then re-read so the UI shows the result at once. */
  async control(c: NowPlayingControl): Promise<boolean> {
    let ok = false;
    try {
      ok = await this.o.api.control(c);
    } catch {
      ok = false;
    }
    if (ok) await this.poll(this.gen);
    return ok;
  }

  private async poll(gen: number): Promise<void> {
    let next: NowPlaying | null;
    try {
      next = normalizeNowPlaying(await this.o.api.current());
    } catch {
      return; // keep the last answer
    }
    if (gen !== this.gen) return; // deactivated while asking
    this.update(next);
  }

  private update(next: NowPlaying | null): void {
    if (same(next, this.last)) return;
    this.last = next;
    this.o.onChange(next);
  }
}
