import { generateRoomCode } from "@swarm/core";
import { randomInt } from "node:crypto";
import type { ServerConfig } from "./config";
import { serverNowMs } from "./config";
import { Room } from "./Room";
import { createStateStore } from "./store/create";
import type { StateStore, TombstoneReason } from "./store/types";
import { TOMBSTONE_TTL_MS } from "./store/types";
import { signJoinToken } from "./tokens";

export type { TombstoneReason } from "./store/types";
export type { Tombstone } from "./store/types";

export class RoomRegistry {
  /** Process-local Room instances (hold live WebSocket refs). */
  private rooms = new Map<string, Room>();
  private readonly config: ServerConfig;
  readonly store: StateStore;

  constructor(config: ServerConfig, store?: StateStore) {
    this.config = config;
    this.store = store ?? createStateStore(config);
  }

  async create(): Promise<Room> {
    let code = "";
    for (let attempt = 0; attempt < 64; attempt++) {
      code = generateRoomCode((max) => randomInt(max));
      const existing = this.rooms.has(code) || (await this.store.getRoom(code));
      const tomb = await this.store.getTombstone(code);
      if (!existing && !tomb) break;
    }
    if (this.rooms.has(code) || (await this.store.getRoom(code))) {
      throw new Error("Failed to allocate room code");
    }
    const joinToken = signJoinToken(this.config.joinTokenSecret, {
      code,
      exp: Date.now() + this.config.joinTokenTtlMs,
    });
    const room = new Room({
      code,
      joinToken,
      maxNodes: this.config.maxNodes,
      resumeGraceMs: this.config.resumeGraceMs,
      idleTimeoutMs: this.config.idleTimeoutMs,
      store: this.store,
      assetTtlMs: this.config.assetTtlMs,
    });
    this.rooms.set(code, room);
    await this.store.deleteTombstone(code);
    await this.store.putRoom(
      {
        code,
        joinToken,
        createdAt: room.createdAt,
        lastActivityMs: room.lastActivityMs,
        hostNodeId: null,
        maxNodes: this.config.maxNodes,
        throwAllowed: false,
        currentAssetId: null,
      },
      this.config.idleTimeoutMs,
    );
    return room;
  }

  get(code: string): Room | undefined {
    return this.rooms.get(code);
  }

  async lookup(
    code: string,
  ): Promise<{ room: Room } | { error: "ROOM_NOT_FOUND" | "ROOM_EXPIRED" }> {
    const room = this.rooms.get(code);
    if (room) return { room };
    const tomb = await this.store.getTombstone(code);
    if (tomb) return { error: "ROOM_EXPIRED" };
    // Room may have expired via Redis TTL
    const meta = await this.store.getRoom(code);
    if (!meta) return { error: "ROOM_NOT_FOUND" };
    // Metadata exists but this process has no live sockets — treat as not found
    // for join (single-process Phase 1). Multi-instance sticky routing is future work.
    return { error: "ROOM_NOT_FOUND" };
  }

  async close(code: string, reason: TombstoneReason): Promise<Room | undefined> {
    const room = this.rooms.get(code);
    if (!room) return undefined;
    room.session.stopSpatialLoop();
    this.rooms.delete(code);
    await this.store.deleteRoom(code);
    await this.store.deleteRoomState(code);
    await this.store.clearNodes(code);
    await this.store.clearAssets(code);
    await this.store.putTombstone(
      {
        code,
        expiredAt: serverNowMs(),
        reason,
      },
      TOMBSTONE_TTL_MS,
    );
    return room;
  }

  all(): Room[] {
    return [...this.rooms.values()];
  }

  /** Sweep idle rooms. Tombstone TTLs are handled by the store (Redis EXPIRE / memory expiry). */
  async sweep(now = serverNowMs()): Promise<Room[]> {
    const closed: Room[] = [];
    for (const room of this.rooms.values()) {
      if (room.isIdle(now)) {
        closed.push(room);
        await this.close(room.code, "idle");
      }
    }
    return closed;
  }

  async dispose(): Promise<void> {
    await this.store.close();
  }
}
