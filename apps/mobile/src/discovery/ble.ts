import { ROOM_CODE_ALPHABET, ROOM_CODE_LENGTH } from "@swarm/core/protocol";

/** "SWRM" "SPKR": everything before the 32-bit hash in the advertised service UUID. */
export const BLE_UUID_PREFIX = "5357524d-5350-4b52-8000-0000";

/** Same, for rooms joined over the Bluetooth data link (the last group says which kind of room it is). */
export const BLE_UUID_PREFIX_BT = "5357524d-5350-4b52-8000-0001";

export type AdvertMode = "cloud" | "bluetooth";

/** 32-bit FNV-1a over a salted, upper-cased code. */
export function hashRoomCode(code: string): number {
  let h = 0x811c9dc5;
  const s = `swarm.ble.v1:${code.toUpperCase()}`;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h >>> 0;
}

/**
 * The whole advertisement: one service UUID, fixed prefix plus the hash. iOS cannot advertise
 * service data, so the hash rides in the UUID itself. No device name, id or user data is sent.
 */
export function advertUuid(code: string, mode: AdvertMode = "cloud"): string {
  const prefix = mode === "bluetooth" ? BLE_UUID_PREFIX_BT : BLE_UUID_PREFIX;
  return prefix + hashRoomCode(code).toString(16).padStart(8, "0");
}

export function parseAdvert(uuid: string): { hash: number; mode: AdvertMode } | null {
  const u = uuid.toLowerCase();
  if (u.length !== 36) return null;
  const mode: AdvertMode | null = u.startsWith(BLE_UUID_PREFIX_BT) ? "bluetooth" : u.startsWith(BLE_UUID_PREFIX) ? "cloud" : null;
  if (!mode) return null;
  const hex = u.slice(BLE_UUID_PREFIX.length);
  return /^[0-9a-f]{8}$/.test(hex) ? { hash: parseInt(hex, 16), mode } : null;
}

export function parseAdvertUuid(uuid: string): number | null {
  return parseAdvert(uuid)?.hash ?? null;
}

const resolved = new Map<number, string | null>();
const MAX_CACHED = 256;

/** The cached answer for this hash: a code, null (searched, none), or undefined (not searched yet). */
export function cachedCodeForHash(hash: number): string | null | undefined {
  return resolved.get(hash);
}

/**
 * Finds the room code whose hash this is. There are only ~0.9M valid codes, so this is a short
 * search; results are cached. The code is not a secret (it is shown on the host's screen).
 */
export function resolveCodeFromHash(hash: number): string | null {
  const cached = resolved.get(hash);
  if (cached !== undefined) return cached;
  const a = ROOM_CODE_ALPHABET;
  let found: string | null = null;
  const code = new Array<string>(ROOM_CODE_LENGTH);
  const walk = (i: number): boolean => {
    if (i === ROOM_CODE_LENGTH) {
      const c = code.join("");
      if (hashRoomCode(c) === hash) {
        found = c;
        return true;
      }
      return false;
    }
    for (const ch of a) {
      code[i] = ch;
      if (walk(i + 1)) return true;
    }
    return false;
  };
  walk(0);
  if (resolved.size >= MAX_CACHED) resolved.delete(resolved.keys().next().value as number); // bounded: adverts are untrusted
  resolved.set(hash, found);
  return found;
}
