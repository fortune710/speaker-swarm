import type {
  AnyMessage,
  PresenceNode,
  Role,
  ServerMessage,
} from "@swarm/core";
import { PROTOCOL_VERSION } from "@swarm/core";
import { serverNowMs } from "./config";
import { RoomSessionController } from "./roomState";
import type { StateStore } from "./store/types";
import { randomId } from "./tokens";

export interface ConnectedClient {
  nodeId: string;
  role: Role;
  displayName?: string;
  resumeToken: string;
  /** Process-local socket — never persisted to StateStore. */
  ws: ServerWebSocketLike;
  lastSeenMs: number;
  rateWindowStart: number;
  rateCount: number;
  /** The device's own speaker-type guess from join; the host can override it. */
  speakerGuess?: NonNullable<PresenceNode["speakerType"]>;
}

export interface ServerWebSocketLike {
  send(data: string | Uint8Array): void;
  /** Bytes queued but not yet flushed (Bun ServerWebSocket); used for backpressure. */
  getBufferedAmount?(): number;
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
  store?: StateStore;
  assetTtlMs?: number;
}

/** Most speakers a host may drive natively in one room (each is a virtual node on the map). */
export const MAX_VIRTUAL_ENDPOINTS = 8;

export class Room {
  readonly code: string;
  readonly joinToken: string;
  readonly createdAt = serverNowMs();
  private readonly maxNodes: number;
  private readonly resumeGraceMs: number;
  readonly idleTimeoutMs: number;
  private readonly assetTtlMs: number;
  readonly store?: StateStore;
  /** Layout / latency / surround / throw controller. */
  readonly session: RoomSessionController;
  /** Process-local connected sockets. */
  private clients = new Map<string, ConnectedClient>();
  /** Fallback resume index when no StateStore is attached (tests). */
  private resumeIndex = new Map<string, { nodeId: string; role: Role; expiresAt: number }>();
  private hostNodeId: string | null = null;
  throwAllowed = false;
  lastActivityMs = serverNowMs();
  /** Bumped on each host disconnect/resume to invalidate obsolete close timers. */
  hostCloseGeneration = 0;
  /** Local cache of asset metadata; durable copy lives in StateStore. */
  assets = new Map<string, RoomAsset>();
  assetReady = new Map<string, Set<string>>(); // assetId -> nodeIds
  assetFailed = new Map<string, Set<string>>();
  currentAssetId: string | null = null;
  transportPlaying = false;
  transportPositionMs = 0;
  transportAnchorHostMs = 0;
  /** Active live stream (DEF-221); replayed to late joiners. */
  stream: {
    streamId: string;
    sourceKind: "system-audio" | "browser-tab";
    codec: "opus" | "pcm";
    frameMs: 20;
    sampleRate: 48000;
    channels: 2;
    playoutDelayMs: number;
  } | null = null;

  constructor(opts: RoomOptions) {
    this.code = opts.code;
    this.joinToken = opts.joinToken;
    this.maxNodes = opts.maxNodes;
    this.resumeGraceMs = opts.resumeGraceMs;
    this.idleTimeoutMs = opts.idleTimeoutMs;
    this.assetTtlMs = opts.assetTtlMs ?? 60 * 60 * 1000;
    this.store = opts.store;
    this.session = new RoomSessionController(this);
    void this.session.loadFromStore();
  }

  get size(): number {
    return this.clients.size;
  }

  getHostId(): string | null {
    return this.hostNodeId;
  }

  touch(): void {
    this.lastActivityMs = serverNowMs();
    void this.store?.touchRoom(this.code, this.lastActivityMs, this.idleTimeoutMs);
  }

  isIdle(now = serverNowMs()): boolean {
    return now - this.lastActivityMs > this.idleTimeoutMs;
  }

  async createHost(ws: ServerWebSocketLike, displayName?: string): Promise<ConnectedClient> {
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
    await this.persistNode(client);
    await this.store?.patchRoom(
      this.code,
      { hostNodeId: nodeId, lastActivityMs: this.lastActivityMs },
      this.idleTimeoutMs,
    );
    return client;
  }

  async join(
    ws: ServerWebSocketLike,
    opts: {
      resumeToken?: string;
      displayName?: string;
      speakerType?: NonNullable<PresenceNode["speakerType"]>;
    },
  ): Promise<ConnectedClient | { error: "ROOM_FULL" }> {
    if (opts.resumeToken) {
      const pending = await this.takeResume(opts.resumeToken);
      if (pending) {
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
          speakerGuess: opts.speakerType,
        };
        this.clients.set(pending.nodeId, client);
        if (pending.role === "host") this.hostNodeId = pending.nodeId;
        ws.data.nodeId = pending.nodeId;
        ws.data.roomCode = this.code;
        this.touch();
        await this.persistNode(client);
        if (pending.role === "host") {
          await this.store?.patchRoom(
            this.code,
            { hostNodeId: pending.nodeId, lastActivityMs: this.lastActivityMs },
            this.idleTimeoutMs,
          );
        }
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
      speakerGuess: opts.speakerType,
    };
    this.clients.set(nodeId, client);
    ws.data.nodeId = nodeId;
    ws.data.roomCode = this.code;
    this.touch();
    await this.persistNode(client);
    return client;
  }

  async disconnect(nodeId: string): Promise<{ hostLeft: boolean; closedImmediately: boolean }> {
    const client = this.clients.get(nodeId);
    if (!client) return { hostLeft: false, closedImmediately: false };
    this.clients.delete(nodeId);
    // Wall-clock expiry so StateStore / Redis TTLs agree (not serverNowMs).
    const expiresAt = Date.now() + this.resumeGraceMs;
    const pending = { nodeId: client.nodeId, role: client.role, expiresAt };
    if (this.store) {
      await this.store.putResume(this.code, client.resumeToken, pending, this.resumeGraceMs);
      await this.store.deleteNode(this.code, nodeId);
    } else {
      this.resumeIndex.set(client.resumeToken, pending);
    }
    const hostLeft = client.role === "host" || nodeId === this.hostNodeId;
    this.touch();
    return { hostLeft, closedImmediately: false };
  }

  get(nodeId: string): ConnectedClient | undefined {
    return this.clients.get(nodeId);
  }

  async setRole(nodeId: string, role: Role): Promise<PresenceNode | null> {
    const client = this.clients.get(nodeId);
    if (!client || role === "host") return null;
    client.role = role;
    this.touch();
    await this.persistNode(client);
    return this.toPresence(client);
  }

  /** Speakers the host plays to natively (e.g. Bluetooth); they have no socket of their own. */
  private virtualNodes = new Map<string, { displayName: string; speakerType: NonNullable<PresenceNode["speakerType"]> }>();

  static virtualId(endpointId: string): string {
    return `ep:${endpointId}`;
  }

  isVirtual(nodeId: string): boolean {
    return this.virtualNodes.has(nodeId);
  }

  /** `created` is false when the endpoint was already registered (its name/type are refreshed). */
  addVirtualNode(
    endpointId: string,
    displayName: string,
    speakerType: NonNullable<PresenceNode["speakerType"]>,
  ): { node: PresenceNode; created: boolean } | "full" {
    const nodeId = Room.virtualId(endpointId);
    const exists = this.virtualNodes.has(nodeId);
    if (!exists && this.virtualNodes.size >= MAX_VIRTUAL_ENDPOINTS) return "full";
    this.virtualNodes.set(nodeId, { displayName, speakerType });
    return { node: this.virtualPresence(nodeId), created: !exists };
  }

  /** Returns the removed node id, or null if there was no such endpoint. */
  removeVirtualNode(endpointId: string): string | null {
    const nodeId = Room.virtualId(endpointId);
    if (!this.virtualNodes.delete(nodeId)) return null;
    delete this.session.durable.latencyByNode[nodeId];
    return nodeId;
  }

  private virtualPresence(nodeId: string): PresenceNode {
    const v = this.virtualNodes.get(nodeId)!;
    const lat = this.session.durable.latencyByNode[nodeId];
    const layout = this.session.durable.layoutNodes.find((n) => n.nodeId === nodeId);
    return {
      nodeId,
      role: "node",
      displayName: v.displayName,
      connected: true,
      lastSeenHostMs: serverNowMs(),
      calibrated: layout?.calibrated,
      outputLatencyMs: lat?.measuredOutputLatencyMs,
      delayTrimMs: lat?.delayTrimMs,
      skewWarning: lat?.skewWarning,
      health: "ok",
      virtual: true,
      ...this.deviceOverlay(nodeId, v.speakerType, v.displayName),
    };
  }

  /** What the host chose for a speaker, layered over what the device or endpoint reported. */
  private deviceOverlay(
    nodeId: string,
    reportedType: PresenceNode["speakerType"],
    reportedName: string | undefined,
  ): Pick<PresenceNode, "speakerType" | "displayName" | "muted" | "solo" | "levelGain"> {
    const d = this.session.durable.devices?.[nodeId];
    return {
      speakerType: d?.speakerType ?? reportedType,
      displayName: d?.displayName ?? reportedName,
      muted: d?.muted ?? false,
      solo: this.session.durable.soloNodeIds?.includes(nodeId) ?? false,
      levelGain: d?.levelGain ?? 1,
    };
  }

  /** The speaker type to render with: the host's choice, else the device's guess, else the endpoint's. */
  speakerTypeOf(nodeId: string): PresenceNode["speakerType"] {
    return (
      this.session.durable.devices?.[nodeId]?.speakerType ??
      this.clients.get(nodeId)?.speakerGuess ??
      this.virtualNodes.get(nodeId)?.speakerType
    );
  }

  /** Does this room know a speaker with this id (connected node or host-driven endpoint)? */
  hasNode(nodeId: string): boolean {
    return this.clients.has(nodeId) || this.virtualNodes.has(nodeId);
  }

  /** Presence for one node, or null when it is not in the room. */
  presenceOf(nodeId: string): PresenceNode | null {
    const c = this.clients.get(nodeId);
    if (c) return this.toPresence(c);
    if (this.virtualNodes.has(nodeId)) return this.virtualPresence(nodeId);
    return null;
  }

  presenceList(): PresenceNode[] {
    return [
      ...[...this.clients.values()].map((c) => this.toPresence(c)),
      ...[...this.virtualNodes.keys()].map((id) => this.virtualPresence(id)),
    ];
  }

  toPresence(client: ConnectedClient): PresenceNode {
    const lat = this.session.durable.latencyByNode[client.nodeId];
    const layout = this.session.durable.layoutNodes.find((n) => n.nodeId === client.nodeId);
    return {
      nodeId: client.nodeId,
      role: client.role,
      displayName: client.displayName,
      connected: true,
      lastSeenHostMs: client.lastSeenMs,
      throwAllowed: this.throwAllowed,
      calibrated: layout?.calibrated,
      outputLatencyMs: lat?.measuredOutputLatencyMs,
      delayTrimMs: lat?.delayTrimMs,
      skewWarning: lat?.skewWarning,
      health: "ok",
      ...this.deviceOverlay(client.nodeId, client.speakerGuess, client.displayName),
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

  /**
   * Fan a binary audio frame out to everyone but the sender. A client whose
   * socket already has more than `maxBufferedBytes` queued is skipped: live
   * audio that arrives late is worthless, and queueing it would stall the rest.
   */
  relayBinary(
    data: Uint8Array,
    fromNodeId: string,
    maxBufferedBytes: number,
  ): { sent: number; dropped: number } {
    let sent = 0;
    let dropped = 0;
    for (const c of this.clients.values()) {
      if (c.nodeId === fromNodeId) continue;
      if ((c.ws.getBufferedAmount?.() ?? 0) > maxBufferedBytes) {
        dropped++;
        continue;
      }
      try {
        c.ws.send(data);
        sent++;
      } catch {
        dropped++;
      }
    }
    return { sent, dropped };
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

  async persistThrowAllowed(): Promise<void> {
    await this.store?.patchRoom(
      this.code,
      { throwAllowed: this.throwAllowed, lastActivityMs: this.lastActivityMs },
      this.idleTimeoutMs,
    );
  }

  private async persistNode(client: ConnectedClient): Promise<void> {
    await this.store?.putNode(this.code, {
      nodeId: client.nodeId,
      role: client.role,
      displayName: client.displayName,
      resumeToken: client.resumeToken,
      lastSeenMs: client.lastSeenMs,
    });
  }

  private async takeResume(
    token: string,
  ): Promise<{ nodeId: string; role: Role } | null> {
    if (this.store) {
      const pending = await this.store.takeResume(this.code, token);
      if (!pending) return null;
      if (pending.expiresAt <= Date.now()) return null;
      return { nodeId: pending.nodeId, role: pending.role };
    }
    const pending = this.resumeIndex.get(token);
    if (!pending || pending.expiresAt <= Date.now()) {
      this.resumeIndex.delete(token);
      return null;
    }
    this.resumeIndex.delete(token);
    return { nodeId: pending.nodeId, role: pending.role };
  }
}
