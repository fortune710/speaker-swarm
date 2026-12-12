import type { RoomAsset } from "../Room";
import type { RedisCommands } from "./redisCommands";
import type {
  NodeRecord,
  ResumePending,
  RoomDurableState,
  RoomRecord,
  StateStore,
  Tombstone,
} from "./types";

export interface RedisStateStoreOptions {
  redis: RedisCommands;
  /** Key namespace prefix, default `swarm:`. */
  keyPrefix?: string;
}

function ttlSeconds(ttlMs: number): number {
  if (ttlMs <= 0) return 0;
  return Math.max(1, Math.ceil(ttlMs / 1000));
}

/**
 * Redis-backed StateStore. Activated when `REDIS_URL` is set.
 * Uses native Redis TTLs for room idle expiry, resume grace,
 * tombstones, and asset metadata.
 */
export class RedisStateStore implements StateStore {
  private readonly redis: RedisCommands;
  private readonly prefix: string;

  constructor(opts: RedisStateStoreOptions) {
    this.redis = opts.redis;
    this.prefix = opts.keyPrefix ?? "swarm:";
  }

  private k(...parts: string[]): string {
    return `${this.prefix}${parts.join(":")}`;
  }

  private roomsSet(): string {
    return this.k("rooms");
  }

  private roomKey(code: string): string {
    return this.k("room", code);
  }

  private nodesKey(code: string): string {
    return this.k("room", code, "nodes");
  }

  private resumeKey(code: string, token: string): string {
    return this.k("room", code, "resume", token);
  }

  private assetKey(code: string, assetId: string): string {
    return this.k("room", code, "asset", assetId);
  }

  private assetsSet(code: string): string {
    return this.k("room", code, "assets");
  }

  private tombstoneKey(code: string): string {
    return this.k("tombstone", code);
  }

  private roomStateKey(code: string): string {
    return this.k("room", code, "state");
  }

  async putRoom(record: RoomRecord, ttlMs: number): Promise<void> {
    const key = this.roomKey(record.code);
    const sec = ttlSeconds(ttlMs);
    if (sec > 0) {
      await this.redis.set(key, JSON.stringify(record), "EX", sec);
    } else {
      await this.redis.set(key, JSON.stringify(record));
    }
    await this.redis.sadd(this.roomsSet(), record.code);
  }

  async getRoom(code: string): Promise<RoomRecord | null> {
    const raw = await this.redis.get(this.roomKey(code));
    if (!raw) {
      await this.redis.srem(this.roomsSet(), code);
      return null;
    }
    return JSON.parse(raw) as RoomRecord;
  }

  async deleteRoom(code: string): Promise<void> {
    const assetIds = await this.redis.smembers(this.assetsSet(code));
    const keys = [
      this.roomKey(code),
      this.nodesKey(code),
      this.assetsSet(code),
      this.roomStateKey(code),
      ...assetIds.map((id) => this.assetKey(code, id)),
    ];
    if (keys.length) await this.redis.del(...keys);
    await this.redis.srem(this.roomsSet(), code);
  }

  async touchRoom(code: string, lastActivityMs: number, ttlMs: number): Promise<void> {
    const room = await this.getRoom(code);
    if (!room) return;
    room.lastActivityMs = lastActivityMs;
    await this.putRoom(room, ttlMs);
  }

  async listRoomCodes(): Promise<string[]> {
    const codes = await this.redis.smembers(this.roomsSet());
    const live: string[] = [];
    for (const code of codes) {
      if ((await this.redis.exists(this.roomKey(code))) > 0) {
        live.push(code);
      } else {
        await this.redis.srem(this.roomsSet(), code);
      }
    }
    return live;
  }

  async patchRoom(
    code: string,
    patch: Partial<Pick<RoomRecord, "hostNodeId" | "throwAllowed" | "currentAssetId" | "lastActivityMs">>,
    ttlMs: number,
  ): Promise<void> {
    const room = await this.getRoom(code);
    if (!room) return;
    Object.assign(room, patch);
    await this.putRoom(room, ttlMs);
  }

  async putNode(code: string, node: NodeRecord): Promise<void> {
    await this.redis.hset(this.nodesKey(code), node.nodeId, JSON.stringify(node));
  }

  async getNode(code: string, nodeId: string): Promise<NodeRecord | null> {
    const raw = await this.redis.hget(this.nodesKey(code), nodeId);
    return raw ? (JSON.parse(raw) as NodeRecord) : null;
  }

  async deleteNode(code: string, nodeId: string): Promise<void> {
    await this.redis.hdel(this.nodesKey(code), nodeId);
  }

  async listNodes(code: string): Promise<NodeRecord[]> {
    const all = await this.redis.hgetall(this.nodesKey(code));
    if (!all) return [];
    return Object.values(all).map((raw) => JSON.parse(raw) as NodeRecord);
  }

  async clearNodes(code: string): Promise<void> {
    await this.redis.del(this.nodesKey(code));
  }

  async putResume(
    code: string,
    token: string,
    pending: ResumePending,
    ttlMs: number,
  ): Promise<void> {
    const key = this.resumeKey(code, token);
    const sec = ttlSeconds(ttlMs);
    if (sec > 0) {
      await this.redis.set(key, JSON.stringify(pending), "EX", sec);
    } else {
      await this.redis.set(key, JSON.stringify(pending));
    }
  }

  async takeResume(code: string, token: string): Promise<ResumePending | null> {
    const key = this.resumeKey(code, token);
    const raw = await this.redis.get(key);
    if (!raw) return null;
    await this.redis.del(key);
    const pending = JSON.parse(raw) as ResumePending;
    if (pending.expiresAt <= Date.now()) return null;
    return pending;
  }

  async deleteResume(code: string, token: string): Promise<void> {
    await this.redis.del(this.resumeKey(code, token));
  }

  async putAsset(code: string, asset: RoomAsset, ttlMs: number): Promise<void> {
    const key = this.assetKey(code, asset.assetId);
    const sec = ttlSeconds(ttlMs);
    if (sec > 0) {
      await this.redis.set(key, JSON.stringify(asset), "EX", sec);
    } else {
      await this.redis.set(key, JSON.stringify(asset));
    }
    await this.redis.sadd(this.assetsSet(code), asset.assetId);
  }

  async getAsset(code: string, assetId: string): Promise<RoomAsset | null> {
    const raw = await this.redis.get(this.assetKey(code, assetId));
    if (!raw) {
      await this.redis.srem(this.assetsSet(code), assetId);
      return null;
    }
    return JSON.parse(raw) as RoomAsset;
  }

  async deleteAsset(code: string, assetId: string): Promise<void> {
    await this.redis.del(this.assetKey(code, assetId));
    await this.redis.srem(this.assetsSet(code), assetId);
  }

  async listAssets(code: string): Promise<RoomAsset[]> {
    const ids = await this.redis.smembers(this.assetsSet(code));
    const out: RoomAsset[] = [];
    for (const id of ids) {
      const asset = await this.getAsset(code, id);
      if (asset) out.push(asset);
    }
    return out;
  }

  async clearAssets(code: string): Promise<void> {
    const ids = await this.redis.smembers(this.assetsSet(code));
    if (ids.length) {
      await this.redis.del(...ids.map((id) => this.assetKey(code, id)), this.assetsSet(code));
    } else {
      await this.redis.del(this.assetsSet(code));
    }
  }

  async putTombstone(tombstone: Tombstone, ttlMs: number): Promise<void> {
    const key = this.tombstoneKey(tombstone.code);
    const sec = ttlSeconds(ttlMs);
    if (sec > 0) {
      await this.redis.set(key, JSON.stringify(tombstone), "EX", sec);
    } else {
      await this.redis.set(key, JSON.stringify(tombstone));
    }
  }

  async getTombstone(code: string): Promise<Tombstone | null> {
    const raw = await this.redis.get(this.tombstoneKey(code));
    return raw ? (JSON.parse(raw) as Tombstone) : null;
  }

  async deleteTombstone(code: string): Promise<void> {
    await this.redis.del(this.tombstoneKey(code));
  }

  async putRoomState(code: string, state: RoomDurableState, ttlMs: number): Promise<void> {
    const key = this.roomStateKey(code);
    const sec = ttlSeconds(ttlMs);
    if (sec > 0) {
      await this.redis.set(key, JSON.stringify(state), "EX", sec);
    } else {
      await this.redis.set(key, JSON.stringify(state));
    }
  }

  async getRoomState(code: string): Promise<RoomDurableState | null> {
    const raw = await this.redis.get(this.roomStateKey(code));
    return raw ? (JSON.parse(raw) as RoomDurableState) : null;
  }

  async deleteRoomState(code: string): Promise<void> {
    await this.redis.del(this.roomStateKey(code));
  }

  async close(): Promise<void> {
    this.redis.close?.();
  }

  /** Expose key helpers for tests. */
  keyOf = {
    room: (code: string) => this.roomKey(code),
    nodes: (code: string) => this.nodesKey(code),
    resume: (code: string, token: string) => this.resumeKey(code, token),
    asset: (code: string, assetId: string) => this.assetKey(code, assetId),
    assets: (code: string) => this.assetsSet(code),
    tombstone: (code: string) => this.tombstoneKey(code),
    roomState: (code: string) => this.roomStateKey(code),
    rooms: () => this.roomsSet(),
  };
}
