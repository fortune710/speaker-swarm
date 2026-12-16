import {
  PROTOCOL_VERSION,
  can,
  decodeFramePacket,
  safeParseMessage,
  type AnyMessage,
  type ClientMessage,
  type Role,
} from "@swarm/core";
import type { ServerConfig } from "./config";
import { serverNowMs } from "./config";
import type { ConnectedClient, Room, ServerWebSocketLike } from "./Room";
import { MAX_VIRTUAL_ENDPOINTS } from "./Room";
import type { RoomRegistry } from "./RoomRegistry";
import { verifyJoinToken } from "./tokens";

function errorMsg(
  code:
    | "ROOM_NOT_FOUND"
    | "ROOM_EXPIRED"
    | "ROOM_FULL"
    | "BAD_MESSAGE"
    | "UNSUPPORTED_VERSION"
    | "FORBIDDEN",
  message: string,
  refId?: string,
) {
  return {
    v: PROTOCOL_VERSION,
    type: "error" as const,
    code,
    message: message.slice(0, 240),
    refId,
  };
}

/** ~32 frames of raw PCM; beyond this a node is too far behind for live audio. */
const MAX_CLIENT_BUFFERED_BYTES = 256 * 1024;

interface SocketMeta {
  badFrames: number;
  badWindowStart: number;
  hostCloseGen?: number;
}

const socketMeta = new WeakMap<object, SocketMeta>();

function metaFor(ws: ServerWebSocketLike): SocketMeta {
  let m = socketMeta.get(ws as object);
  if (!m) {
    m = { badFrames: 0, badWindowStart: serverNowMs() };
    socketMeta.set(ws as object, m);
  }
  return m;
}

export class MessageRouter {
  constructor(
    private readonly registry: RoomRegistry,
    private readonly config: ServerConfig,
  ) {}

  handleRaw(ws: ServerWebSocketLike, raw: string | Buffer): void {
    const meta = metaFor(ws);
    const now = serverNowMs();
    if (now - meta.badWindowStart > 1000) {
      meta.badWindowStart = now;
      meta.badFrames = 0;
    }

    if (typeof raw !== "string" && !(raw instanceof Buffer)) {
      this.noteBad(ws, meta, "Unsupported payload");
      return;
    }
    // Binary live-audio frame ("SW" magic): host → nodes fast path, no JSON.
    if (typeof raw !== "string" && raw.length >= 2 && raw[0] === 0x53 && raw[1] === 0x57) {
      this.onAudioFrame(ws, meta, raw);
      return;
    }
    const text = typeof raw === "string" ? raw : raw.toString("utf8");
    if (Buffer.byteLength(text, "utf8") > this.config.maxMessageBytes) {
      this.noteBad(ws, meta, "Message too large");
      return;
    }

    // Pre-parse rate limit for unauthenticated / malformed flood
    if (meta.badFrames >= this.config.rateLimitPerSec) {
      ws.send(JSON.stringify(errorMsg("BAD_MESSAGE", "Rate limit exceeded")));
      return;
    }

    let json: unknown;
    try {
      json = JSON.parse(text);
    } catch {
      this.noteBad(ws, meta, "Invalid JSON");
      return;
    }

    if (
      typeof json === "object" &&
      json !== null &&
      "v" in json &&
      (json as { v: unknown }).v !== PROTOCOL_VERSION
    ) {
      this.noteBad(ws, meta, `Expected protocol v${PROTOCOL_VERSION}`, "UNSUPPORTED_VERSION");
      return;
    }

    // Bound calib.report before deep zod validation
    if (
      typeof json === "object" &&
      json !== null &&
      (json as { type?: string }).type === "calib.report"
    ) {
      const measurements = (json as { measurements?: unknown }).measurements;
      if (Array.isArray(measurements) && measurements.length > 64) {
        this.noteBad(ws, meta, "Too many measurements");
        return;
      }
    }

    const parsed = safeParseMessage(json);
    if (!parsed.success) {
      this.noteBad(ws, meta, "Invalid message");
      return;
    }

    const msg = parsed.data as ClientMessage;
    void this.dispatch(ws, msg);
  }

  /** Host-only, only while a stream is active, only well-formed frames. */
  private onAudioFrame(ws: ServerWebSocketLike, meta: SocketMeta, raw: Buffer): void {
    const room = ws.data.roomCode ? this.registry.get(ws.data.roomCode) : undefined;
    const client = ws.data.nodeId ? room?.get(ws.data.nodeId) : undefined;
    if (!room || !client || client.role !== "host" || !room.stream) return;
    if (raw.length > this.config.maxMessageBytes) {
      this.noteBad(ws, meta, "Frame too large");
      return;
    }
    try {
      decodeFramePacket(raw);
    } catch {
      this.noteBad(ws, meta, "Invalid audio frame");
      return;
    }
    client.lastSeenMs = serverNowMs();
    room.touch();
    room.relayBinary(raw, client.nodeId, MAX_CLIENT_BUFFERED_BYTES);
  }

  private noteBad(
    ws: ServerWebSocketLike,
    meta: SocketMeta,
    message: string,
    code: "BAD_MESSAGE" | "UNSUPPORTED_VERSION" = "BAD_MESSAGE",
  ): void {
    meta.badFrames += 1;
    ws.send(JSON.stringify(errorMsg(code, message)));
  }

  private rateLimit(client: ConnectedClient): boolean {
    const now = serverNowMs();
    if (now - client.rateWindowStart > 1000) {
      client.rateWindowStart = now;
      client.rateCount = 0;
    }
    client.rateCount += 1;
    return client.rateCount <= this.config.rateLimitPerSec;
  }

  private ensureNoMembership(ws: ServerWebSocketLike): boolean {
    if (ws.data.roomCode && ws.data.nodeId) {
      const room = this.registry.get(ws.data.roomCode);
      const existing = room?.get(ws.data.nodeId);
      if (existing && existing.ws === ws) {
        return false;
      }
    }
    return true;
  }

  private async dispatch(ws: ServerWebSocketLike, msg: ClientMessage): Promise<void> {
    switch (msg.type) {
      case "room.create":
        await this.onCreate(ws, msg);
        return;
      case "room.join":
        await this.onJoin(ws, msg);
        return;
      case "ping":
        ws.send(JSON.stringify({ v: PROTOCOL_VERSION, type: "pong" }));
        return;
      case "clock.ping":
        this.onClockPing(ws, msg);
        return;
      default:
        break;
    }

    const roomCode = ws.data.roomCode;
    const nodeId = ws.data.nodeId;
    if (!roomCode || !nodeId) {
      ws.send(JSON.stringify(errorMsg("FORBIDDEN", "Not in a room", msg.id)));
      return;
    }
    const room = this.registry.get(roomCode);
    if (!room) {
      ws.send(JSON.stringify(errorMsg("ROOM_NOT_FOUND", "Room gone", msg.id)));
      return;
    }
    const client = room.get(nodeId);
    if (!client) {
      ws.send(JSON.stringify(errorMsg("FORBIDDEN", "Unknown node", msg.id)));
      return;
    }
    if (!this.rateLimit(client)) {
      ws.send(JSON.stringify(errorMsg("BAD_MESSAGE", "Rate limit exceeded", msg.id)));
      return;
    }
    client.lastSeenMs = serverNowMs();
    room.touch();

    if (!can(client.role, msg.type)) {
      ws.send(
        JSON.stringify(
          errorMsg("FORBIDDEN", `Role ${client.role} cannot send ${msg.type}`, msg.id),
        ),
      );
      return;
    }

    switch (msg.type) {
      case "room.leave":
        await this.onLeave(room, client);
        break;
      case "relay":
        room.sendTo(
          msg.to,
          { ...msg, v: PROTOCOL_VERSION, from: client.nodeId } as AnyMessage,
          client.nodeId,
        );
        break;
      case "rtc.offer":
      case "rtc.answer":
      case "rtc.ice":
        room.send(msg.to, {
          ...msg,
          v: PROTOCOL_VERSION,
          from: client.nodeId,
        } as AnyMessage);
        break;
      case "role.set":
        await this.onRoleSet(room, client, msg.nodeId, msg.role);
        break;
      case "room.permissions":
        room.throwAllowed = msg.throwAllowed;
        await room.persistThrowAllowed();
        room.broadcast({
          v: PROTOCOL_VERSION,
          type: "room.permissions",
          throwAllowed: room.throwAllowed,
        });
        room.broadcast({
          v: PROTOCOL_VERSION,
          type: "presence.delta",
          updated: room.presenceList(),
        });
        break;
      case "transport.play":
      case "transport.pause":
      case "transport.seek":
        this.onTransport(room, msg);
        break;
      case "asset.ready":
        room.markAssetReady(msg.assetId, client.nodeId);
        this.broadcastReadiness(room, msg.assetId);
        break;
      case "asset.failed":
        room.markAssetFailed(msg.assetId, client.nodeId);
        this.broadcastReadiness(room, msg.assetId);
        break;
      case "calib.prepare":
        if (room.session.calibrationBusy()) {
          ws.send(JSON.stringify(errorMsg("BAD_MESSAGE", "A calibration is already running", msg.id)));
          break;
        }
        room.session.beginCalibSession(msg.sessionId);
        room.broadcast({ ...msg, v: PROTOCOL_VERSION } as AnyMessage);
        break;
      case "calib.start":
        if (!room.session.isCurrentCalibSession(msg.sessionId)) break;
        room.broadcast({ ...msg, v: PROTOCOL_VERSION } as AnyMessage);
        break;
      case "calib.cancel":
        // A stale cancel (older session id) must not end a newer one.
        if (!room.session.isCurrentCalibSession(msg.sessionId)) break;
        room.session.cancelCalibSession(msg.sessionId);
        room.broadcast({ ...msg, v: PROTOCOL_VERSION } as AnyMessage);
        break;
      case "calib.single": {
        if (!room.hasNode(msg.nodeId)) {
          ws.send(JSON.stringify(errorMsg("BAD_MESSAGE", "Unknown speaker", msg.id)));
          break;
        }
        const r = room.session.startSingleCalibration(msg.nodeId, client.nodeId);
        if (!r.ok) ws.send(JSON.stringify(errorMsg("BAD_MESSAGE", r.message, msg.id)));
        break;
      }
      case "calib.ready":
        // A quick one-device calibration handles its own readiness; the host's full flow does not.
        if (room.session.onCalibReady(client.nodeId, msg.sessionId, msg.mic)) break;
        room.broadcast({ ...msg, v: PROTOCOL_VERSION } as AnyMessage, client.nodeId);
        break;
      case "calib.report":
        if (room.session.ingestCalibReport(client.nodeId, msg.sessionId, msg.measurements)) {
          room.broadcast({ ...msg, v: PROTOCOL_VERSION } as AnyMessage, client.nodeId);
        }
        break;
      case "layout.override":
        room.session.overridePosition(msg.nodeId, msg.position);
        break;
      case "layout.transform":
        room.session.setTransform(msg.rotationRad, msg.flipX, msg.flipY);
        break;
      case "layout.reset":
        room.session.resetManual(msg.nodeId);
        break;
      case "latency.report":
        room.session.reportLatency(
          client.nodeId,
          msg.measuredOutputLatencyMs,
          msg.sessionId,
        );
        break;
      case "delay.trim":
        room.session.setDelayTrim(msg.nodeId, msg.delayTrimMs);
        break;
      case "endpoint.add": {
        const r = room.addVirtualNode(msg.endpointId, msg.displayName, msg.speakerType);
        if (r === "full") {
          ws.send(
            JSON.stringify(
              errorMsg("BAD_MESSAGE", `A room can hold at most ${MAX_VIRTUAL_ENDPOINTS} speakers`, msg.id),
            ),
          );
          break;
        }
        room.broadcast({
          v: PROTOCOL_VERSION,
          type: "presence.delta",
          ...(r.created ? { added: [r.node] } : { updated: [r.node] }),
        });
        room.session.broadcastDeviceState();
        break;
      }
      case "endpoint.remove": {
        const removed = room.removeVirtualNode(msg.endpointId);
        if (removed) {
          room.broadcast({ v: PROTOCOL_VERSION, type: "presence.delta", removed: [removed] });
          room.session.broadcastDeviceState();
          room.session.solveAndBroadcast();
        }
        break;
      }
      case "surround.set":
        room.session.setSurround({
          enabled: msg.enabled,
          presetId: msg.presetId,
          intensity: msg.intensity,
          speed: msg.speed,
        });
        break;
      case "audio.energy":
        room.session.setEnergy(msg.level, msg.beatCount);
        break;
      case "device.set":
        if (!room.hasNode(msg.nodeId)) {
          ws.send(JSON.stringify(errorMsg("BAD_MESSAGE", "Unknown speaker", msg.id)));
          break;
        }
        room.session.setDevice(msg.nodeId, {
          muted: msg.muted,
          solo: msg.solo,
          displayName: msg.displayName,
          speakerType: msg.speakerType,
        });
        break;
      case "device.normalize":
        if (!room.session.normalizeLevels()) {
          ws.send(
            JSON.stringify(
              errorMsg("BAD_MESSAGE", "Calibrate the room first: no loudness readings yet", msg.id),
            ),
          );
        }
        break;
      case "throw.intent":
        if (!room.throwAllowed && client.role !== "host") {
          room.send(
            client.nodeId,
            errorMsg("FORBIDDEN", "Throwing is disabled by the host", msg.id),
          );
          break;
        }
        room.session.startThrow(
          client.nodeId,
          msg.soundId,
          msg.origin,
          msg.velocity,
          msg.targetNodeId,
          msg.hostTimeMs,
        );
        break;
      case "stream.start":
        room.stream = {
          streamId: msg.streamId,
          sourceKind: msg.sourceKind,
          codec: msg.codec,
          frameMs: msg.frameMs,
          sampleRate: msg.sampleRate,
          channels: msg.channels,
          playoutDelayMs: msg.playoutDelayMs,
        };
        room.broadcast({ ...msg, v: PROTOCOL_VERSION } as AnyMessage);
        break;
      case "stream.config":
        if (room.stream?.streamId === msg.streamId) {
          room.stream.playoutDelayMs = msg.playoutDelayMs;
          room.broadcast({ ...msg, v: PROTOCOL_VERSION } as AnyMessage);
        }
        break;
      case "stream.stop":
        if (room.stream?.streamId === msg.streamId) room.stream = null;
        room.broadcast({ ...msg, v: PROTOCOL_VERSION } as AnyMessage);
        break;
      case "stream.stats": {
        const hostId = room.getHostId();
        if (hostId && hostId !== client.nodeId) {
          room.send(hostId, { ...msg, v: PROTOCOL_VERSION } as AnyMessage);
        }
        break;
      }
      case "node.health":
        room.broadcast(
          {
            v: PROTOCOL_VERSION,
            type: "presence.delta",
            updated: [
              {
                ...room.toPresence(client),
                health: msg.status,
                batteryLevel: msg.batteryLevel,
                connected: msg.status !== "offline",
              },
            ],
          },
          client.nodeId,
        );
        if (
          msg.status === "low_battery" &&
          room.session.durable.lowBatteryPolicy === "drop"
        ) {
          // Soft-degrade: mark inactive for spatial redistribution via health
          room.session.ensureSpatialLoop();
        }
        break;
      case "demo.play":
        room.broadcast({ ...msg, v: PROTOCOL_VERSION } as AnyMessage);
        break;
      default:
        break;
    }
  }

  private async onCreate(
    ws: ServerWebSocketLike,
    msg: Extract<ClientMessage, { type: "room.create" }>,
  ): Promise<void> {
    if (!this.ensureNoMembership(ws)) {
      ws.send(JSON.stringify(errorMsg("FORBIDDEN", "Already in a room", msg.id)));
      return;
    }
    const room = await this.registry.create();
    const host = await room.createHost(ws, msg.displayName);
    ws.send(
      JSON.stringify({
        v: PROTOCOL_VERSION,
        type: "room.created",
        code: room.code,
        joinToken: room.joinToken,
        nodeId: host.nodeId,
        resumeToken: host.resumeToken,
        role: "host",
        id: msg.id,
      }),
    );
    ws.send(
      JSON.stringify({
        v: PROTOCOL_VERSION,
        type: "presence.update",
        nodes: room.presenceList(),
      }),
    );
  }

  private async onJoin(
    ws: ServerWebSocketLike,
    msg: Extract<ClientMessage, { type: "room.join" }>,
  ): Promise<void> {
    // Allow resume on same socket only when already bound to same code+node
    if (ws.data.roomCode && ws.data.nodeId) {
      const existingRoom = this.registry.get(ws.data.roomCode);
      const existing = existingRoom?.get(ws.data.nodeId);
      if (existing && existing.ws === ws) {
        if (msg.resumeToken && msg.code === ws.data.roomCode) {
          // Already joined — acknowledge
          ws.send(
            JSON.stringify({
              v: PROTOCOL_VERSION,
              type: "room.joined",
              code: existingRoom!.code,
              nodeId: existing.nodeId,
              resumeToken: existing.resumeToken,
              role: existing.role,
              nodes: existingRoom!.presenceList(),
              throwAllowed: existingRoom!.throwAllowed,
              serverTimeMs: serverNowMs(),
              id: msg.id,
            }),
          );
          return;
        }
        ws.send(JSON.stringify(errorMsg("FORBIDDEN", "Already in a room", msg.id)));
        return;
      }
    }

    const found = await this.registry.lookup(msg.code);
    if ("error" in found) {
      ws.send(JSON.stringify(errorMsg(found.error, `Cannot join ${msg.code}`, msg.id)));
      return;
    }
    const { room } = found;

    if (msg.joinToken) {
      const verified = verifyJoinToken(
        this.config.joinTokenSecret,
        msg.joinToken,
        Date.now(),
      );
      if (!verified || verified.code !== room.code) {
        ws.send(JSON.stringify(errorMsg("FORBIDDEN", "Invalid join token", msg.id)));
        return;
      }
    }

    const result = await room.join(ws, {
      resumeToken: msg.resumeToken,
      displayName: msg.displayName,
      speakerType: msg.speakerType,
    });
    if ("error" in result) {
      ws.send(JSON.stringify(errorMsg(result.error, "Room is full", msg.id)));
      return;
    }

    const client = result;
    if (client.role === "host") {
      // Clear obsolete host-close generations on successful host resume
      const m = metaFor(ws);
      m.hostCloseGen = (m.hostCloseGen ?? 0) + 1;
      room.hostCloseGeneration = (room.hostCloseGeneration ?? 0) + 1;
    }

    ws.send(
      JSON.stringify({
        v: PROTOCOL_VERSION,
        type: "room.joined",
        code: room.code,
        nodeId: client.nodeId,
        resumeToken: client.resumeToken,
        role: client.role,
        nodes: room.presenceList(),
        throwAllowed: room.throwAllowed,
        serverTimeMs: serverNowMs(),
        id: msg.id,
      }),
    );

    room.broadcast(
      {
        v: PROTOCOL_VERSION,
        type: "presence.delta",
        added: [room.toPresence(client)],
      },
      client.nodeId,
    );
    // Existing nodes recompute their gates now that a speaker joined (e.g. a returning solo).
    room.session.broadcastDeviceState();

    if (room.currentAssetId) {
      const asset = room.assets.get(room.currentAssetId);
      if (asset) {
        room.send(client.nodeId, {
          v: PROTOCOL_VERSION,
          type: "asset.load",
          assetId: asset.assetId,
          url: `/rooms/${room.code}/assets/${asset.assetId}`,
          sha256: asset.sha256,
          mime: asset.mime,
          bytes: asset.bytes,
        });
        room.send(client.nodeId, {
          v: PROTOCOL_VERSION,
          type: "transport.state",
          playing: room.transportPlaying,
          assetId: room.currentAssetId,
          positionMs: room.transportPositionMs,
          hostTimeMs: room.transportAnchorHostMs,
        });
      }
    }

    if (room.stream) {
      room.send(client.nodeId, {
        v: PROTOCOL_VERSION,
        type: "stream.start",
        ...room.stream,
      });
    }

    // Catch-up durable layout / latency / surround for late joiners
    if (room.session.durable.layoutNodes.length) {
      room.send(client.nodeId, {
        v: PROTOCOL_VERSION,
        type: "layout.update",
        nodes: room.session.durable.layoutNodes,
        transform: room.session.durable.layoutTransform,
      });
    }
    const latencyNodes = Object.entries(room.session.durable.latencyByNode).map(
      ([nodeId, s]) => ({
        nodeId,
        measuredOutputLatencyMs: s.measuredOutputLatencyMs,
        delayTrimMs: s.delayTrimMs,
        skewWarning: s.skewWarning,
        sessionId: s.sessionId,
        calibratedAtHostMs: s.calibratedAtHostMs,
      }),
    );
    if (latencyNodes.length) {
      room.send(client.nodeId, {
        v: PROTOCOL_VERSION,
        type: "latency.state",
        nodes: latencyNodes,
      });
    }
    room.send(client.nodeId, {
      v: PROTOCOL_VERSION,
      type: "surround.state",
      ...room.session.durable.surround,
    });
    room.send(client.nodeId, room.session.deviceStateMessage());
    const spot = room.session.spotlightStateMessage();
    if (spot) room.send(client.nodeId, spot);
  }

  private async onLeave(room: Room, client: ConnectedClient): Promise<void> {
    const { hostLeft } = await room.disconnect(client.nodeId);
    room.broadcast({
      v: PROTOCOL_VERSION,
      type: "presence.delta",
      removed: [client.nodeId],
    });
    // A soloed speaker leaving changes everyone else's gate.
    room.session.broadcastDeviceState();
    if (hostLeft) {
      const gen = (room.hostCloseGeneration = (room.hostCloseGeneration ?? 0) + 1);
      const deadline = serverNowMs() + this.config.resumeGraceMs;
      setTimeout(() => {
        void (async () => {
          const still = this.registry.get(room.code);
          if (!still) return;
          if (still.hostCloseGeneration !== gen) return;
          if (serverNowMs() < deadline) return;
          const host = still.getHostId();
          const hostClient = host ? still.get(host) : undefined;
          if (!hostClient) {
            still.broadcast({
              v: PROTOCOL_VERSION,
              type: "room.closed",
              code: still.code,
              reason: "host_left",
            });
            await this.registry.close(still.code, "host_left");
          }
        })();
      }, this.config.resumeGraceMs);
    }
  }

  private onClockPing(
    ws: ServerWebSocketLike,
    msg: Extract<ClientMessage, { type: "clock.ping" }>,
  ): void {
    const t1 = serverNowMs();
    const t2 = serverNowMs();
    ws.send(
      JSON.stringify({
        v: PROTOCOL_VERSION,
        type: "clock.pong",
        t0: msg.t0,
        t1,
        t2,
      }),
    );
  }

  private async onRoleSet(
    room: Room,
    host: ConnectedClient,
    targetId: string,
    role: Exclude<Role, "host">,
  ): Promise<void> {
    const updated = await room.setRole(targetId, role);
    if (!updated) {
      room.send(host.nodeId, errorMsg("BAD_MESSAGE", "Cannot set role"));
      return;
    }
    room.broadcast({
      v: PROTOCOL_VERSION,
      type: "presence.delta",
      updated: [updated],
    });
  }

  private onTransport(room: Room, msg: ClientMessage): void {
    if (msg.type === "transport.play") {
      room.currentAssetId = msg.assetId;
      room.transportPlaying = true;
      room.transportPositionMs = msg.positionMs;
      room.transportAnchorHostMs = msg.hostTimeMs;
    } else if (msg.type === "transport.pause") {
      room.transportPlaying = false;
      room.transportPositionMs = msg.positionMs;
      room.transportAnchorHostMs = msg.hostTimeMs;
    } else if (msg.type === "transport.seek") {
      room.transportPositionMs = msg.positionMs;
      room.transportAnchorHostMs = msg.hostTimeMs;
    }
    room.broadcast({ ...msg, v: PROTOCOL_VERSION } as AnyMessage);
  }

  private broadcastReadiness(room: Room, assetId: string): void {
    const r = room.readiness(assetId);
    room.broadcast({
      v: PROTOCOL_VERSION,
      type: "asset.readiness",
      assetId,
      ready: r.ready,
      pending: r.pending,
      failed: r.failed,
    });
  }

  onSocketClose(ws: ServerWebSocketLike): void {
    const roomCode = ws.data.roomCode;
    const nodeId = ws.data.nodeId;
    if (!roomCode || !nodeId) return;
    const room = this.registry.get(roomCode);
    if (!room) return;
    const client = room.get(nodeId);
    if (!client || client.ws !== ws) return;
    void this.onLeave(room, client);
  }
}
