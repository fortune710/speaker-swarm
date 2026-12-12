import { generateRoomCode } from "@swarm/core";
import { randomInt } from "node:crypto";
import type { ServerConfig } from "./config";
import { serverNowMs } from "./config";
import { Room } from "./Room";
import { signJoinToken } from "./tokens";

export type TombstoneReason = "host_left" | "idle" | "explicit";

export interface Tombstone {
  code: string;
  expiredAt: number;
  reason: TombstoneReason;
}

export class RoomRegistry {
  private rooms = new Map<string, Room>();
  private tombstones = new Map<string, Tombstone>();
  private readonly config: ServerConfig;

  constructor(config: ServerConfig) {
    this.config = config;
  }

  create(): Room {
    let code = "";
    for (let attempt = 0; attempt < 64; attempt++) {
      code = generateRoomCode((max) => randomInt(max));
      if (!this.rooms.has(code) && !this.tombstones.has(code)) break;
    }
    if (this.rooms.has(code)) {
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
    });
    this.rooms.set(code, room);
    this.tombstones.delete(code);
    return room;
  }

  get(code: string): Room | undefined {
    return this.rooms.get(code);
  }

  lookup(code: string): { room: Room } | { error: "ROOM_NOT_FOUND" | "ROOM_EXPIRED" } {
    const room = this.rooms.get(code);
    if (room) return { room };
    if (this.tombstones.has(code)) return { error: "ROOM_EXPIRED" };
    return { error: "ROOM_NOT_FOUND" };
  }

  close(code: string, reason: TombstoneReason): Room | undefined {
    const room = this.rooms.get(code);
    if (!room) return undefined;
    this.rooms.delete(code);
    this.tombstones.set(code, {
      code,
      expiredAt: serverNowMs(),
      reason,
    });
    return room;
  }

  all(): Room[] {
    return [...this.rooms.values()];
  }

  /** Sweep idle rooms and expired resume tokens / tombstones. */
  sweep(now = serverNowMs()): Room[] {
    const closed: Room[] = [];
    for (const room of this.rooms.values()) {
      if (room.isIdle(now)) {
        closed.push(room);
        this.close(room.code, "idle");
      }
    }
    // Drop old tombstones after 24h
    for (const [code, t] of this.tombstones) {
      if (now - t.expiredAt > 24 * 60 * 60 * 1000) {
        this.tombstones.delete(code);
      }
    }
    return closed;
  }
}
