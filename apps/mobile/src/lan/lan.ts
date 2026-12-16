import { ROOM_CODE_ALPHABET, ROOM_CODE_LENGTH } from "@swarm/core/protocol";

import type { Timers } from "../playback/timers";
import { isPrivateAddr } from "./networkGuard";

/** mDNS service type shared with the desktop relay. */
export const LAN_SERVICE_TYPE = "_swarmspeaker._tcp";
/** Hosts re-announce this often; a room not refreshed within STALE_AFTER_MS is gone. */
export const HEARTBEAT_MS = 3_000;
export const STALE_AFTER_MS = 10_000;
/** A TXT entry is `key=value` in at most 255 bytes: leave room for `name=`. */
const MAX_NAME_BYTES = 250;

export function truncateUtf8(s: string, maxBytes: number): string {
  const enc = new TextEncoder();
  if (enc.encode(s).length <= maxBytes) return s;
  let out = "";
  let used = 0;
  for (const ch of s) {
    const n = enc.encode(ch).length;
    if (used + n > maxBytes) break;
    out += ch;
    used += n;
  }
  return out;
}

export interface TxtInput {
  code: string;
  name: string;
  beat: number;
  /** Hex SHA-256 of the relay certificate, so a phone can pin a self-signed one. */
  fingerprint?: string;
  /** False for a plain `ws://` relay (a phone-hosted one). Default true, like the desktop relay. */
  tls?: boolean;
}

export function buildTxt(i: TxtInput): Record<string, string> {
  const txt: Record<string, string> = { code: i.code, name: truncateUtf8(i.name, MAX_NAME_BYTES), hb: String(i.beat) };
  if (i.fingerprint) txt.fp = i.fingerprint;
  if (i.tls === false) txt.tls = "0";
  return txt;
}

export interface ParsedTxt {
  code: string;
  name: string;
  tls: boolean;
  fingerprint: string | undefined;
}

export function parseTxt(txt: Record<string, string>): ParsedTxt | null {
  const code = txt.code ?? "";
  if (code.length !== ROOM_CODE_LENGTH || ![...code].every((c) => ROOM_CODE_ALPHABET.includes(c))) return null;
  return { code, name: txt.name ?? "", tls: txt.tls !== "0", fingerprint: txt.fp };
}

export interface LanRoom extends ParsedTxt {
  host: string;
  port: number;
}

export interface LanAnnouncement {
  fullname: string;
  host: string;
  port: number;
  txt: Record<string, string>;
}

interface Seen {
  room: LanRoom;
  lastSeenMs: number;
}

/** Rooms heard on the local network. Mirrors the desktop relay's discovery rules. */
export class LanRooms {
  private seen = new Map<string, Seen>();
  private listeners = new Set<() => void>();
  private cancelPrune: (() => void) | null = null;

  constructor(private readonly o: { timers: Timers; now: () => number; localOnly?: boolean }) {}

  start(): void {
    this.cancelPrune ??= this.o.timers.every(() => this.prune(), 1_000);
  }

  stop(): void {
    this.cancelPrune?.();
    this.cancelPrune = null;
    this.seen.clear();
    this.emit();
  }

  found(a: LanAnnouncement): void {
    const parsed = parseTxt(a.txt);
    if (!parsed) return;
    if (this.o.localOnly && !isPrivateAddr(a.host)) return;
    this.seen.set(a.fullname, {
      room: { ...parsed, host: a.host, port: a.port },
      lastSeenMs: this.o.now(),
    });
    this.emit();
  }

  lost(fullname: string): void {
    if (this.seen.delete(fullname)) this.emit();
  }

  list(): LanRoom[] {
    return [...this.seen.values()].map((s) => s.room).sort((a, b) => a.code.localeCompare(b.code));
  }

  subscribe(l: () => void): () => void {
    this.listeners.add(l);
    return () => void this.listeners.delete(l);
  }

  private prune(): void {
    const cutoff = this.o.now() - STALE_AFTER_MS;
    let changed = false;
    for (const [k, s] of this.seen) {
      if (s.lastSeenMs < cutoff) {
        this.seen.delete(k);
        changed = true;
      }
    }
    if (changed) this.emit();
  }

  private emit(): void {
    for (const l of [...this.listeners]) {
      try {
        l();
      } catch {
        // one bad subscriber must not stop the others
      }
    }
  }
}

export function lanSignalingUrl(r: LanRoom): string {
  const host = r.host.includes(":") ? `[${r.host}]` : r.host;
  return `${r.tls ? "wss" : "ws"}://${host}:${r.port}/ws`;
}

/**
 * Builds the `prepare` hook for the signaling client: pins the relay's self-signed certificate
 * before a `wss://` connection to that relay. With no fingerprint to pin, the join is refused
 * instead of switching certificate checks off.
 */
export function createLanPrepare(
  room: LanRoom,
  pin: (host: string, port: number, fingerprint: string) => Promise<void>,
): (url: string) => Promise<void> {
  const target = lanSignalingUrl(room);
  return async (url) => {
    if (url !== target || !room.tls) return;
    if (!room.fingerprint) {
      throw new Error("This relay uses a self-signed certificate and did not share a fingerprint to trust.");
    }
    await pin(room.host, room.port, room.fingerprint);
  };
}
