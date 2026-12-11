import type { RoomAsset } from "../Room";
import type {
  NodeRecord,
  ResumePending,
  RoomDurableState,
  RoomRecord,
  StateStore,
  Tombstone,
} from "./types";

interface Expiring<T> {
  value: T;
  expiresAt: number | null;
}

function alive<T>(entry: Expiring<T> | undefined, now: number): entry is Expiring<T> {
  if (!entry) return false;
  if (entry.expiresAt !== null && entry.expiresAt <= now) return false;
  return true;
}

/**
 * In-process StateStore. Default when `REDIS_URL` is unset so
 * `bun run dev` and CI need zero external services.
 */
export class MemoryStateStore implements StateStore {
  private rooms = new Map<string, Expiring<RoomRecord>>();
  private nodes = new Map<string, Map<string, NodeRecord>>();
  private resumes = new Map<string, Expiring<ResumePending>>();
  private assets = new Map<string, Map<string, Expiring<RoomAsset>>>();
  private tombstones = new Map<string, Expiring<Tombstone>>();
  private roomStates = new Map<string, Expiring<RoomDurableState>>();

  private now(): number {
    return Date.now();
  }

  private resumeKey(code: string, token: string): string {
    return `${code}:${token}`;
  }

  private purgeRoomIfExpired(code: string): void {
    const now = this.now();
    const room = this.rooms.get(code);
    if (room && !alive(room, now)) {
      this.rooms.delete(code);
      this.nodes.delete(code);
      this.assets.delete(code);
      for (const key of this.resumes.keys()) {
        if (key.startsWith(`${code}:`)) this.resumes.delete(key);
      }
    }
  }

  async putRoom(record: RoomRecord, ttlMs: number): Promise<void> {
    this.rooms.set(record.code, {
      value: { ...record },
      expiresAt: ttlMs > 0 ? this.now() + ttlMs : null,
    });
  }

  async getRoom(code: string): Promise<RoomRecord | null> {
    this.purgeRoomIfExpired(code);
    const entry = this.rooms.get(code);
    if (!alive(entry, this.now())) {
      this.rooms.delete(code);
      return null;
    }
    return { ...entry.value };
  }

  async deleteRoom(code: string): Promise<void> {
    this.rooms.delete(code);
    this.nodes.delete(code);
    this.assets.delete(code);
    this.roomStates.delete(code);
    for (const key of [...this.resumes.keys()]) {
      if (key.startsWith(`${code}:`)) this.resumes.delete(key);
    }
  }

  async touchRoom(code: string, lastActivityMs: number, ttlMs: number): Promise<void> {
    const entry = this.rooms.get(code);
    if (!alive(entry, this.now())) return;
    entry.value.lastActivityMs = lastActivityMs;
    entry.expiresAt = ttlMs > 0 ? this.now() + ttlMs : null;
  }

  async listRoomCodes(): Promise<string[]> {
    const now = this.now();
    const codes: string[] = [];
    for (const [code, entry] of this.rooms) {
      if (alive(entry, now)) codes.push(code);
      else {
        this.rooms.delete(code);
        this.nodes.delete(code);
        this.assets.delete(code);
      }
    }
    return codes;
  }

  async patchRoom(
    code: string,
    patch: Partial<Pick<RoomRecord, "hostNodeId" | "throwAllowed" | "currentAssetId" | "lastActivityMs">>,
    ttlMs: number,
  ): Promise<void> {
    const entry = this.rooms.get(code);
    if (!alive(entry, this.now())) return;
    Object.assign(entry.value, patch);
    entry.expiresAt = ttlMs > 0 ? this.now() + ttlMs : null;
  }

  async putNode(code: string, node: NodeRecord): Promise<void> {
    let map = this.nodes.get(code);
    if (!map) {
      map = new Map();
      this.nodes.set(code, map);
    }
    map.set(node.nodeId, { ...node });
  }

  async getNode(code: string, nodeId: string): Promise<NodeRecord | null> {
    const node = this.nodes.get(code)?.get(nodeId);
    return node ? { ...node } : null;
  }

  async deleteNode(code: string, nodeId: string): Promise<void> {
    this.nodes.get(code)?.delete(nodeId);
  }

  async listNodes(code: string): Promise<NodeRecord[]> {
    const map = this.nodes.get(code);
    if (!map) return [];
    return [...map.values()].map((n) => ({ ...n }));
  }

  async clearNodes(code: string): Promise<void> {
    this.nodes.delete(code);
  }

  async putResume(
    code: string,
    token: string,
    pending: ResumePending,
    ttlMs: number,
  ): Promise<void> {
    this.resumes.set(this.resumeKey(code, token), {
      value: { ...pending },
      expiresAt: ttlMs > 0 ? this.now() + ttlMs : pending.expiresAt,
    });
  }

  async takeResume(code: string, token: string): Promise<ResumePending | null> {
    const key = this.resumeKey(code, token);
    const entry = this.resumes.get(key);
    this.resumes.delete(key);
    if (!alive(entry, this.now())) return null;
    if (entry.value.expiresAt <= this.now()) return null;
    return { ...entry.value };
  }

  async deleteResume(code: string, token: string): Promise<void> {
    this.resumes.delete(this.resumeKey(code, token));
  }

  async putAsset(code: string, asset: RoomAsset, ttlMs: number): Promise<void> {
    let map = this.assets.get(code);
    if (!map) {
      map = new Map();
      this.assets.set(code, map);
    }
    map.set(asset.assetId, {
      value: { ...asset },
      expiresAt: ttlMs > 0 ? this.now() + ttlMs : null,
    });
  }

  async getAsset(code: string, assetId: string): Promise<RoomAsset | null> {
    const entry = this.assets.get(code)?.get(assetId);
    if (!alive(entry, this.now())) {
      this.assets.get(code)?.delete(assetId);
      return null;
    }
    return { ...entry.value };
  }

  async deleteAsset(code: string, assetId: string): Promise<void> {
    this.assets.get(code)?.delete(assetId);
  }

  async listAssets(code: string): Promise<RoomAsset[]> {
    const map = this.assets.get(code);
    if (!map) return [];
    const now = this.now();
    const out: RoomAsset[] = [];
    for (const [id, entry] of map) {
      if (alive(entry, now)) out.push({ ...entry.value });
      else map.delete(id);
    }
    return out;
  }

  async clearAssets(code: string): Promise<void> {
    this.assets.delete(code);
  }

  async putTombstone(tombstone: Tombstone, ttlMs: number): Promise<void> {
    this.tombstones.set(tombstone.code, {
      value: { ...tombstone },
      expiresAt: ttlMs > 0 ? this.now() + ttlMs : null,
    });
  }

  async getTombstone(code: string): Promise<Tombstone | null> {
    const entry = this.tombstones.get(code);
    if (!alive(entry, this.now())) {
      this.tombstones.delete(code);
      return null;
    }
    return { ...entry.value };
  }

  async deleteTombstone(code: string): Promise<void> {
    this.tombstones.delete(code);
  }

  async putRoomState(code: string, state: RoomDurableState, ttlMs: number): Promise<void> {
    this.roomStates.set(code, {
      value: structuredClone(state),
      expiresAt: ttlMs > 0 ? this.now() + ttlMs : null,
    });
  }

  async getRoomState(code: string): Promise<RoomDurableState | null> {
    const entry = this.roomStates.get(code);
    if (!alive(entry, this.now())) {
      this.roomStates.delete(code);
      return null;
    }
    return structuredClone(entry.value);
  }

  async deleteRoomState(code: string): Promise<void> {
    this.roomStates.delete(code);
  }

  async close(): Promise<void> {
    this.rooms.clear();
    this.nodes.clear();
    this.resumes.clear();
    this.assets.clear();
    this.tombstones.clear();
    this.roomStates.clear();
  }
}
