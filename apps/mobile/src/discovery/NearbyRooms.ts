import type { Timers } from "../playback/timers";
import { parseAdvertUuid, resolveCodeFromHash } from "./ble";
import type { BleRadio, BleSighting } from "./types";

export interface NearbyRoom {
  code: string;
  rssi: number;
  lastSeenMs: number;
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

export class NearbyRooms {
  private snapshot: NearbySnapshot = { status: "idle", rooms: [] };
  private listeners = new Set<(s: NearbySnapshot) => void>();
  private byCode = new Map<string, NearbyRoom>();
  private cancelPrune: (() => void) | null = null;
  private wanted = false;
  private foreground = true;

  constructor(private readonly o: { radio: BleRadio; timers: Timers; now: () => number }) {}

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
    if (this.snapshot.status !== "scanning") return;
    if (foreground) this.scan();
    else this.halt();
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
  }

  private halt(): void {
    this.o.radio.stopScan();
    this.cancelPrune?.();
    this.cancelPrune = null;
  }

  private onSighting(s: BleSighting): void {
    const hash = parseAdvertUuid(s.uuid);
    if (hash === null) return;
    const code = resolveCodeFromHash(hash);
    if (!code) return;
    this.byCode.set(code, { code, rssi: s.rssi, lastSeenMs: this.o.now() });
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
