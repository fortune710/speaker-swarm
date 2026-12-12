import type { Role } from "@swarm/core";
import type { RoomAsset } from "../Room";

export type TombstoneReason = "host_left" | "idle" | "explicit";

export interface Tombstone {
  code: string;
  expiredAt: number;
  reason: TombstoneReason;
}

/** Durable room lifecycle metadata (no sockets). */
export interface RoomRecord {
  code: string;
  joinToken: string;
  createdAt: number;
  lastActivityMs: number;
  hostNodeId: string | null;
  maxNodes: number;
  throwAllowed: boolean;
  currentAssetId: string | null;
}

/** Durable node record — WebSocket stays process-local. */
export interface NodeRecord {
  nodeId: string;
  role: Role;
  displayName?: string;
  resumeToken: string;
  lastSeenMs: number;
}

export interface ResumePending {
  nodeId: string;
  role: Role;
  expiresAt: number;
}

/**
 * Durable / shareable room metadata store.
 *
 * Active WebSocket references must remain process-local on `Room`.
 * This store holds room lifecycle, node records, resume tokens,
 * asset metadata, and ROOM_EXPIRED tombstones.
 */
export interface StateStore {
  // --- Room lifecycle ---
  putRoom(record: RoomRecord, ttlMs: number): Promise<void>;
  getRoom(code: string): Promise<RoomRecord | null>;
  deleteRoom(code: string): Promise<void>;
  touchRoom(code: string, lastActivityMs: number, ttlMs: number): Promise<void>;
  listRoomCodes(): Promise<string[]>;
  patchRoom(
    code: string,
    patch: Partial<Pick<RoomRecord, "hostNodeId" | "throwAllowed" | "currentAssetId" | "lastActivityMs">>,
    ttlMs: number,
  ): Promise<void>;

  // --- Node records (roles / resume tokens without sockets) ---
  putNode(code: string, node: NodeRecord): Promise<void>;
  getNode(code: string, nodeId: string): Promise<NodeRecord | null>;
  deleteNode(code: string, nodeId: string): Promise<void>;
  listNodes(code: string): Promise<NodeRecord[]>;
  clearNodes(code: string): Promise<void>;

  // --- Resume grace window ---
  putResume(code: string, token: string, pending: ResumePending, ttlMs: number): Promise<void>;
  /** Atomically read + remove a resume token if still valid. */
  takeResume(code: string, token: string): Promise<ResumePending | null>;
  deleteResume(code: string, token: string): Promise<void>;

  // --- Asset metadata ---
  putAsset(code: string, asset: RoomAsset, ttlMs: number): Promise<void>;
  getAsset(code: string, assetId: string): Promise<RoomAsset | null>;
  deleteAsset(code: string, assetId: string): Promise<void>;
  listAssets(code: string): Promise<RoomAsset[]>;
  clearAssets(code: string): Promise<void>;

  // --- ROOM_EXPIRED tombstones ---
  putTombstone(tombstone: Tombstone, ttlMs: number): Promise<void>;
  getTombstone(code: string): Promise<Tombstone | null>;
  deleteTombstone(code: string): Promise<void>;

  close(): Promise<void>;
}

export const TOMBSTONE_TTL_MS = 24 * 60 * 60 * 1000;
