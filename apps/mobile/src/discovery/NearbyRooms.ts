import type { Timers } from "../playback/timers";
import { cachedCodeForHash, parseAdvert, resolveCodeFromHash, type AdvertMode } from "./ble";
import type { BleRadio, BleSighting } from "./types";

export interface NearbyRoom {
  code: string;
  rssi: number;
  lastSeenMs: number;
  /** "bluetooth": join over the Bluetooth data link. "cloud": heard nearby, join over the internet. */
  mode: AdvertMode;
}

export type UnavailableReason = "permission-denied" | "bluetooth-off" | "unsupported";

export interface NearbySnapshot {
  status: "idle" | "scanning" | "unavailable";
  reason?: UnavailableReason;
  /** Strongest signal first. RSSI is only a sort hint, never a position. */
  rooms: NearbyRoom[];
}

const STALE_MS = 10_000;
const PRUNE_EVERY_MS = 1_000;
const WATCH_EVERY_MS = 2_000;
/** An uncached hash costs a full search of the code space, so unknown adverts get one per window. */
const UNCACHED_SEARCH_EVERY_MS = 1_000;

export interface HashResolver {
  cached(hash: number): string | null | undefined;
  resolve(hash: number): string | null;
}

const defaultResolver: HashResolver = { cached: cachedCodeForHash, resolve: resolveCodeFromHash };

export class NearbyRooms {
  private snapshot: NearbySnapshot = { status: "idle", rooms: [] };
  private listeners = new Set<(s: NearbySnapshot) => void>();
  private byCode = new Map<string, NearbyRoom>();
  private cancelPrune: (() => void) | null = null;
  private wanted = false;
  private foreground = true;
  private cancelWatch: (() => void) | null = null;
  private lastSearchMs = Number.NEGATIVE_INFINITY;

  constructor(
    private readonly o: { radio: BleRadio; timers: Timers; now: () => number; resolver?: HashResolver },
  ) {}

  getSnapshot(): NearbySnapshot {
    return this.snapshot;
  }

  subscribe(l: (s: NearbySnapshot) => void): () => void {
    this.listeners.add(l);
    return () => void this.listeners.delete(l);
  }

  async start(): Promise<void> {
    this.halt();
    this.wanted = true;
    const reason = await this.check();
    if (!this.wanted) return; // stopped while the permission prompt was open
    if (reason) {
      this.publish({ status: "unavailable", reason, rooms: [] });
      return;
    }
    this.publish({ status: "scanning", rooms: [] });
    if (this.foreground) this.scan();
  }

  stop(): void {
    this.wanted = false;
    this.halt();
    this.byCode.clear();
    this.publish({ status: "idle", rooms: [] });
  }

  /** iOS only scans in the foreground, so the screen tells us when the app leaves it. */
  setForeground(foreground: boolean): void {
    this.foreground = foreground;
    if (!this.wanted) return;
    if (!foreground) {
      if (this.snapshot.status === "scanning") this.halt();
      return;
    }
    if (this.snapshot.status === "unavailable") {
      // The user may have turned Bluetooth on or changed the permission in Settings.
      void this.start();
      return;
    }
    if (this.snapshot.status !== "scanning") return;
    this.prune(); // rooms that expired while the timers were stopped
    this.scan();
  }

  private async check(): Promise<UnavailableReason | null> {
    const { radio } = this.o;
    if ((await radio.getState()) === "unsupported") return "unsupported";
    if (!(await radio.requestPermission())) return "permission-denied";
    const state = await radio.getState();
    if (state === "unauthorized") return "permission-denied";
    if (state === "unsupported") return "unsupported";
    if (state === "poweredOff") return "bluetooth-off";
    return null;
  }

  private scan(): void {
    this.halt();
    this.o.radio.startScan((s) => this.onSighting(s));
    this.cancelPrune = this.o.timers.every(() => this.prune(), PRUNE_EVERY_MS);
    this.cancelWatch = this.o.timers.every(() => void this.watchState(), WATCH_EVERY_MS);
  }

  private halt(): void {
    this.o.radio.stopScan();
    this.cancelPrune?.();
    this.cancelPrune = null;
    this.cancelWatch?.();
    this.cancelWatch = null;
  }

  /** The permission prompt or the Bluetooth switch can change after the first check. */
  private async watchState(): Promise<void> {
    const state = await this.o.radio.getState();
    if (!this.wanted || this.snapshot.status !== "scanning") return;
    const reason: UnavailableReason | null =
      state === "unauthorized" ? "permission-denied" : state === "poweredOff" ? "bluetooth-off" : state === "unsupported" ? "unsupported" : null;
    if (!reason) return;
    this.halt();
    this.byCode.clear();
    this.publish({ status: "unavailable", reason, rooms: [] });
  }

  private onSighting(s: BleSighting): void {
    const advert = parseAdvert(s.uuid);
    if (advert === null) return;
    const { hash, mode } = advert;
    const resolver = this.o.resolver ?? defaultResolver;
    let code = resolver.cached(hash);
    if (code === undefined) {
      const now = this.o.now();
      if (now - this.lastSearchMs < UNCACHED_SEARCH_EVERY_MS) return; // an advert flood must not block the UI
      this.lastSearchMs = now;
      code = resolver.resolve(hash);
    }
    if (!code) return;
    this.byCode.set(code, { code, rssi: s.rssi, lastSeenMs: this.o.now(), mode });
    this.publishRooms();
  }

  private prune(): void {
    const cutoff = this.o.now() - STALE_MS;
    let changed = false;
    for (const [code, r] of this.byCode) {
      if (r.lastSeenMs < cutoff) {
        this.byCode.delete(code);
        changed = true;
      }
    }
    if (changed) this.publishRooms();
  }

  private publishRooms(): void {
    const rooms = [...this.byCode.values()].sort((a, b) => b.rssi - a.rssi);
    this.publish({ status: this.snapshot.status, reason: this.snapshot.reason, rooms });
  }

  private publish(next: NearbySnapshot): void {
    this.snapshot = next.reason === undefined ? { status: next.status, rooms: next.rooms } : next;
    for (const l of [...this.listeners]) {
      try {
        l(this.snapshot);
      } catch {
        // one bad subscriber must not stop the others
      }
    }
  }
}
