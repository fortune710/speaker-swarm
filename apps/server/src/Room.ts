import type {
  AnyMessage,
  PresenceNode,
  Role,
  ServerMessage,
} from "@swarm/core";
import { PROTOCOL_VERSION } from "@swarm/core";
import { serverNowMs } from "./config";
import { randomId } from "./tokens";

export interface ConnectedClient {
  nodeId: string;
  role: Role;
  displayName?: string;
  resumeToken: string;
  ws: ServerWebSocketLike;
  lastSeenMs: number;
  rateWindowStart: number;
  rateCount: number;
}

export interface ServerWebSocketLike {
  send(data: string): void;
  close(code?: number, reason?: string): void;
  data: { nodeId?: string; roomCode?: string };
}

export interface RoomAsset {
  assetId: string;
  path: string;
  mime: string;
  sha256: string;
  bytes: number;
  createdAt: number;
}

export interface RoomOptions {
  code: string;
  joinToken: string;
  maxNodes: number;
  resumeGraceMs: number;
  idleTimeoutMs: number;
}

export class Room {
  readonly code: string;
  readonly joinToken: string;
  readonly createdAt = serverNowMs();
  private readonly maxNodes: number;
  private readonly resumeGraceMs: number;
  private readonly idleTimeoutMs: number;
  private clients = new Map<string, ConnectedClient>();
  private resumeIndex = new Map<string, { nodeId: string; role: Role; expiresAt: number }>();
  private hostNodeId: string | null = null;
  throwAllowed = false;
  lastActivityMs = serverNowMs();
  /** Bumped on each host disconnect/resume to invalidate obsolete close timers. */
  hostCloseGeneration = 0;
  assets = new Map<string, RoomAsset>();
  assetReady = new Map<string, Set<string>>(); // assetId -> nodeIds
  assetFailed = new Map<string, Set<string>>();
  currentAssetId: string | null = null;
  transportPlaying = false;
  transportPositionMs = 0;
  transportAnchorHostMs = 0;

  constructor(opts: RoomOptions) {
    this.code = opts.code;
    this.joinToken = opts.joinToken;
    this.maxNodes = opts.maxNodes;
    this.resumeGraceMs = opts.resumeGraceMs;
    this.idleTimeoutMs = opts.idleTimeoutMs;
  }

  get size(): number {
    return this.clients.size;
  }

  getHostId(): string | null {
    return this.hostNodeId;
  }

  touch(): void {
    this.lastActivityMs = serverNowMs();
  }

  isIdle(now = serverNowMs()): boolean {
    return now - this.lastActivityMs > this.idleTimeoutMs;
  }

  createHost(ws: ServerWebSocketLike, displayName?: string): ConnectedClient {
    const nodeId = randomId();
    const resumeToken = randomId(24);
    const client: ConnectedClient = {
      nodeId,
      role: "host",
      displayName,
      resumeToken,
      ws,
      lastSeenMs: serverNowMs(),
      rateWindowStart: serverNowMs(),
      rateCount: 0,
    };
    this.hostNodeId = nodeId;
    this.clients.set(nodeId, client);
    ws.data.nodeId = nodeId;
    ws.data.roomCode = this.code;
    this.touch();
    return client;
  }

  join(
    ws: ServerWebSocketLike,
    opts: { resumeToken?: string; displayName?: string },
  ): ConnectedClient | { error: "ROOM_FULL" } {
    if (opts.resumeToken) {
      const pending = this.resumeIndex.get(opts.resumeToken);
      if (pending && pending.expiresAt > serverNowMs()) {
        this.resumeIndex.delete(opts.resumeToken);
        const resumeToken = randomId(24);
        const client: ConnectedClient = {
          nodeId: pending.nodeId,
          role: pending.role,
          displayName: opts.displayName,
          resumeToken,
          ws,
          lastSeenMs: serverNowMs(),
          rateWindowStart: serverNowMs(),
          rateCount: 0,
        };
        this.clients.set(pending.nodeId, client);
        if (pending.role === "host") this.hostNodeId = pending.nodeId;
        ws.data.nodeId = pending.nodeId;
        ws.data.roomCode = this.code;
        this.touch();
        return client;
      }
    }

    if (this.clients.size >= this.maxNodes) {
      return { error: "ROOM_FULL" };
    }

    const nodeId = randomId();
    const resumeToken = randomId(24);
    const client: ConnectedClient = {
      nodeId,
      role: "node",
      displayName: opts.displayName,
      resumeToken,
      ws,
      lastSeenMs: serverNowMs(),
      rateWindowStart: serverNowMs(),
      rateCount: 0,
    };
    this.clients.set(nodeId, client);
    ws.data.nodeId = nodeId;
    ws.data.roomCode = this.code;
    this.touch();
    return client;
  }

  disconnect(nodeId: string): { hostLeft: boolean; closedImmediately: boolean } {
    const client = this.clients.get(nodeId);
    if (!client) return { hostLeft: false, closedImmediately: false };
    this.clients.delete(nodeId);
    this.resumeIndex.set(client.resumeToken, {
      nodeId: client.nodeId,
      role: client.role,
      expiresAt: serverNowMs() + this.resumeGraceMs,
    });
    const hostLeft = client.role === "host" || nodeId === this.hostNodeId;
    this.touch();
    return { hostLeft, closedImmediately: false };
  }

  get(nodeId: string): ConnectedClient | undefined {
    return this.clients.get(nodeId);
  }

  setRole(nodeId: string, role: Role): PresenceNode | null {
    const client = this.clients.get(nodeId);
    if (!client || role === "host") return null;
    client.role = role;
    this.touch();
    return this.toPresence(client);
  }

  presenceList(): PresenceNode[] {
    return [...this.clients.values()].map((c) => this.toPresence(c));
  }

  toPresence(client: ConnectedClient): PresenceNode {
    return {
      nodeId: client.nodeId,
      role: client.role,
      displayName: client.displayName,
      connected: true,
      lastSeenHostMs: client.lastSeenMs,
      throwAllowed: this.throwAllowed,
    };
  }

  broadcast(msg: ServerMessage | AnyMessage, except?: string): void {
    const raw = JSON.stringify(msg);
    for (const c of this.clients.values()) {
      if (except && c.nodeId === except) continue;
      try {
        c.ws.send(raw);
      } catch {
        // ignore broken sockets
      }
    }
  }

  send(nodeId: string, msg: ServerMessage | AnyMessage): void {
    const c = this.clients.get(nodeId);
    if (!c) return;
    c.ws.send(JSON.stringify(msg));
  }

  sendTo(to: string, msg: ServerMessage | AnyMessage, from: string): void {
    if (to === "*") {
      this.broadcast(msg, from);
      return;
    }
    this.send(to, msg);
  }

  envelope<T extends ServerMessage>(msg: Omit<T, "v"> & { v?: 1 }): T {
    return { v: PROTOCOL_VERSION, ...msg } as T;
  }

  markAssetReady(assetId: string, nodeId: string): void {
    let set = this.assetReady.get(assetId);
    if (!set) {
      set = new Set();
      this.assetReady.set(assetId, set);
    }
    set.add(nodeId);
    this.assetFailed.get(assetId)?.delete(nodeId);
  }

  markAssetFailed(assetId: string, nodeId: string): void {
    let set = this.assetFailed.get(assetId);
    if (!set) {
      set = new Set();
      this.assetFailed.set(assetId, set);
    }
    set.add(nodeId);
    this.assetReady.get(assetId)?.delete(nodeId);
  }

  readiness(assetId: string): { ready: string[]; pending: string[]; failed: string[] } {
    const ready = [...(this.assetReady.get(assetId) ?? [])];
    const failed = [...(this.assetFailed.get(assetId) ?? [])];
    const known = new Set([...ready, ...failed]);
    const pending = [...this.clients.keys()].filter((id) => !known.has(id));
    return { ready, pending, failed };
  }
}
