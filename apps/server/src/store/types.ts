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

/** Durable calibrated layout + latency + surround settings (DEF-201–209). */
export interface RoomDurableState {
  layoutNodes: Array<{
    nodeId: string;
    position: { x: number; y: number };
    uncertaintyM: number;
    calibrated: boolean;
    manualOverride?: boolean;
  }>;
  /**
   * Untransformed layout (before flip/rotate). layoutNodes holds the
   * transformed positions; this lets a restored room re-apply transforms.
   * Optional for snapshots written before it existed.
   */
  layoutBase?: Array<{
    nodeId: string;
    position: { x: number; y: number };
    uncertaintyM: number;
    calibrated: boolean;
    manualOverride?: boolean;
  }>;
  layoutTransform: { rotationRad: number; flipX: boolean; flipY: boolean };
  manualOverrides: Record<string, { x: number; y: number }>;
  latencyByNode: Record<
    string,
    {
      measuredOutputLatencyMs: number;
      delayTrimMs: number;
      sessionId: string;
      calibratedAtHostMs: number;
      skewWarning: boolean;
    }
  >;
  surround: {
    enabled: boolean;
    presetId: "noop" | "gentle_drift" | "room_orbit" | "zone_split";
    intensity: "subtle" | "balanced" | "dramatic";
    speed: "slow" | "medium" | "dynamic";
    /** 0 is a valid epoch; use 0 when unset for wire compat. */
    epochHostMs: number;
  };
  /** Host preference when a node reports low battery. */
  lowBatteryPolicy: "keep" | "drop";
  /** Per-speaker host settings (mute, type, level match, name). Absent in older snapshots. */
  devices?: Record<
    string,
    {
      muted: boolean;
      speakerType?: "phone" | "tablet" | "laptop" | "bluetooth_speaker";
      levelGain: number;
      displayName?: string;
    }
  >;
  /** Soloed speakers; when non-empty only these play. */
  soloNodeIds?: string[];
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

  // --- Durable layout / latency / surround (DEF-201+) ---
  putRoomState(code: string, state: RoomDurableState, ttlMs: number): Promise<void>;
  getRoomState(code: string): Promise<RoomDurableState | null>;
  deleteRoomState(code: string): Promise<void>;

  close(): Promise<void>;
}

export function defaultRoomDurableState(): RoomDurableState {
  return {
    layoutNodes: [],
    layoutTransform: { rotationRad: 0, flipX: false, flipY: false },
    manualOverrides: {},
    latencyByNode: {},
    surround: {
      enabled: false,
      presetId: "gentle_drift",
      intensity: "subtle",
      speed: "medium",
      epochHostMs: 0,
    },
    lowBatteryPolicy: "keep",
    devices: {},
    soloNodeIds: [],
  };
}

export const TOMBSTONE_TTL_MS = 24 * 60 * 60 * 1000;
