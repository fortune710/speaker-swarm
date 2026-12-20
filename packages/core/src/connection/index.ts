import { ROOM_CODE_ALPHABET, ROOM_CODE_LENGTH } from "../protocol/types";

/** How a host's room is reached: over the internet, the local network, or a Bluetooth LE link. */
export type ConnectionMode = "cloud" | "lan" | "bluetooth";
export const CONNECTION_MODES: readonly ConnectionMode[] = ["cloud", "lan", "bluetooth"];

export type HostPlatform = "desktop" | "browser" | "mobile";

export interface HostModeOption {
  mode: ConnectionMode;
  enabled: boolean;
  /** Plain-language reason, set whenever `enabled` is false. */
  reason?: string;
}

/** Which modes a host on this platform can run. Disabled modes carry the reason, so the UI can show them. */
export function availableHostModes(a: { platform: HostPlatform }): HostModeOption[] {
  if (a.platform === "desktop") return CONNECTION_MODES.map((mode) => ({ mode, enabled: true }));
  if (a.platform === "browser") {
    return CONNECTION_MODES.map((mode) =>
      mode === "cloud"
        ? { mode, enabled: true }
        : { mode, enabled: false, reason: "Needs the Swarm desktop app: a browser cannot host this." },
    );
  }
  return CONNECTION_MODES.map((mode) => ({
    mode,
    enabled: false,
    reason: "Phones join rooms. Host from the Swarm desktop app.",
  }));
}

/** LAN and Bluetooth rooms must make no internet calls. */
export function isOfflineMode(mode: ConnectionMode): boolean {
  return mode !== "cloud";
}

/** The old boolean "use local network only" setting (stored as "1"/"0") becomes a mode. */
export function migrateLocalOnly(stored: string | null): ConnectionMode {
  return stored === "1" ? "lan" : "cloud";
}

export type NearbyTransport = "lan" | "bluetooth" | "cloud";

export interface LanEndpoint {
  host: string;
  port: number;
  tls: boolean;
  fingerprint?: string;
}

/** One thing heard about one room, from one source (mDNS or a Bluetooth advert). */
export interface NearbySighting {
  code: string;
  transport: NearbyTransport;
  name?: string;
  rssi?: number;
  lan?: LanEndpoint;
  seenMs: number;
}

/** One room, with every way to reach it. */
export interface NearbyRoom {
  code: string;
  name?: string;
  transports: NearbyTransport[];
  /** Strongest Bluetooth signal heard. A sort hint only, never a position. */
  rssi?: number;
  lan?: LanEndpoint;
  lastSeenMs: number;
}

export const NEARBY_STALE_MS = 10_000;

function validCode(code: string): boolean {
  return code.length === ROOM_CODE_LENGTH && [...code].every((c) => ROOM_CODE_ALPHABET.includes(c));
}

/** Merges sightings into one entry per room code, dropping stale ones, strongest signal first. */
export function mergeNearby(
  sightings: readonly NearbySighting[],
  o: { nowMs: number; staleMs?: number },
): NearbyRoom[] {
  const staleMs = o.staleMs ?? NEARBY_STALE_MS;
  const byCode = new Map<string, NearbyRoom>();
  for (const x of sightings) {
    if (!validCode(x.code) || o.nowMs - x.seenMs > staleMs) continue;
    let r = byCode.get(x.code);
    if (!r) {
      r = { code: x.code, transports: [], lastSeenMs: x.seenMs };
      byCode.set(x.code, r);
    }
    if (!r.transports.includes(x.transport)) r.transports.push(x.transport);
    if (x.seenMs > r.lastSeenMs) r.lastSeenMs = x.seenMs;
    if (!r.name && x.name) r.name = x.name;
    if (x.rssi !== undefined && (r.rssi === undefined || x.rssi > r.rssi)) r.rssi = x.rssi;
    if (x.lan) r.lan = x.lan;
  }
  return [...byCode.values()].sort((a, b) => {
    if (a.rssi !== undefined && b.rssi !== undefined && a.rssi !== b.rssi) return b.rssi - a.rssi;
    if ((a.rssi === undefined) !== (b.rssi === undefined)) return a.rssi === undefined ? 1 : -1;
    return a.code < b.code ? -1 : a.code > b.code ? 1 : 0;
  });
}

const PREFERENCE: readonly NearbyTransport[] = ["lan", "bluetooth", "cloud"];

/** The transport to join with: LAN, then Bluetooth, then Cloud; Cloud is skipped when offline. */
export function bestTransport(
  room: Pick<NearbyRoom, "transports">,
  o: { internet: boolean; preferred?: NearbyTransport },
): NearbyTransport | null {
  const ok = (t: NearbyTransport) => room.transports.includes(t) && (t !== "cloud" || o.internet);
  if (o.preferred && ok(o.preferred)) return o.preferred;
  return PREFERENCE.find(ok) ?? null;
}
