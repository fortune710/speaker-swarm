import {
  PROTOCOL_VERSION,
  can,
  safeParseMessage,
  type AnyMessage,
  type ClientMessage,
  type Role,
} from "@swarm/core";
import type { ServerConfig } from "./config";
import { serverNowMs } from "./config";
import type { ConnectedClient, Room, ServerWebSocketLike } from "./Room";
import type { RoomRegistry } from "./RoomRegistry";
import { verifyJoinToken } from "./tokens";

function errorMsg(
  code: "ROOM_NOT_FOUND" | "ROOM_EXPIRED" | "ROOM_FULL" | "BAD_MESSAGE" | "UNSUPPORTED_VERSION" | "FORBIDDEN",
  message: string,
  refId?: string,
) {
  return {
    v: PROTOCOL_VERSION,
    type: "error" as const,
    code,
    message,
    refId,
  };
}

export class MessageRouter {
  constructor(
    private readonly registry: RoomRegistry,
    private readonly config: ServerConfig,
  ) {}

  handleRaw(ws: ServerWebSocketLike, raw: string | Buffer): void {
    if (typeof raw !== "string" && !(raw instanceof Buffer)) {
      ws.send(JSON.stringify(errorMsg("BAD_MESSAGE", "Unsupported payload")));
      return;
    }
    const text = typeof raw === "string" ? raw : raw.toString("utf8");
    if (Buffer.byteLength(text, "utf8") > this.config.maxMessageBytes) {
      ws.send(JSON.stringify(errorMsg("BAD_MESSAGE", "Message too large")));
      return;
    }

    let json: unknown;
    try {
      json = JSON.parse(text);
    } catch {
      ws.send(JSON.stringify(errorMsg("BAD_MESSAGE", "Invalid JSON")));
      return;
    }

    if (
      typeof json === "object" &&
      json !== null &&
      "v" in json &&
      (json as { v: unknown }).v !== PROTOCOL_VERSION
    ) {
      ws.send(
        JSON.stringify(
          errorMsg("UNSUPPORTED_VERSION", `Expected protocol v${PROTOCOL_VERSION}`),
        ),
      );
      return;
    }

    const parsed = safeParseMessage(json);
    if (!parsed.success) {
      ws.send(JSON.stringify(errorMsg("BAD_MESSAGE", parsed.error.message)));
      return;
    }

    const msg = parsed.data as ClientMessage;
    this.dispatch(ws, msg);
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

  private dispatch(ws: ServerWebSocketLike, msg: ClientMessage): void {
    switch (msg.type) {
      case "room.create":
        this.onCreate(ws, msg);
        return;
      case "room.join":
        this.onJoin(ws, msg);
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
        this.onLeave(room, client);
        break;
      case "relay":
        room.sendTo(
          msg.to,
          { ...msg, v: PROTOCOL_VERSION },
          client.nodeId,
        );
        break;
      case "rtc.offer":
      case "rtc.answer":
      case "rtc.ice":
        room.send(msg.to, { ...msg, v: PROTOCOL_VERSION } as AnyMessage);
        break;
      case "role.set":
        this.onRoleSet(room, client, msg.nodeId, msg.role);
        break;
      case "room.permissions":
        room.throwAllowed = msg.throwAllowed;
        room.broadcast({
          v: PROTOCOL_VERSION,
          type: "room.permissions",
          throwAllowed: room.throwAllowed,
        });
        // Also refresh presence throwAllowed flags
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
      case "calib.start":
      case "calib.cancel":
        room.broadcast({ ...msg, v: PROTOCOL_VERSION } as AnyMessage, client.nodeId);
        // Also send to host itself for local orchestration mirrors
        room.broadcast({ ...msg, v: PROTOCOL_VERSION } as AnyMessage);
        break;
      case "calib.ready":
      case "calib.report":
        room.broadcast({ ...msg, v: PROTOCOL_VERSION } as AnyMessage, client.nodeId);
        break;
      default:
        break;
    }
  }

  private onCreate(
    ws: ServerWebSocketLike,
    msg: Extract<ClientMessage, { type: "room.create" }>,
  ): void {
    const room = this.registry.create();
    const host = room.createHost(ws, msg.displayName);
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

  private onJoin(
    ws: ServerWebSocketLike,
    msg: Extract<ClientMessage, { type: "room.join" }>,
  ): void {
    const found = this.registry.lookup(msg.code);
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
        // Token optional for manual code entry; ignore invalid when not required
        // But if provided and invalid, reject
        ws.send(JSON.stringify(errorMsg("FORBIDDEN", "Invalid join token", msg.id)));
        return;
      }
    }

    const result = room.join(ws, {
      resumeToken: msg.resumeToken,
      displayName: msg.displayName,
    });
    if ("error" in result) {
      ws.send(JSON.stringify(errorMsg(result.error, "Room is full", msg.id)));
      return;
    }

    const client = result;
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

    // Late joiner sync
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
  }

  private onLeave(room: Room, client: ConnectedClient): void {
    const { hostLeft } = room.disconnect(client.nodeId);
    room.broadcast({
      v: PROTOCOL_VERSION,
      type: "presence.delta",
      removed: [client.nodeId],
    });
    if (hostLeft) {
      // Grace: keep room alive for resumeGraceMs then close
      setTimeout(() => {
        const still = this.registry.get(room.code);
        if (!still) return;
        const host = still.getHostId();
        const hostClient = host ? still.get(host) : undefined;
        if (!hostClient) {
          still.broadcast({
            v: PROTOCOL_VERSION,
            type: "room.closed",
            code: still.code,
            reason: "host_left",
          });
          this.registry.close(still.code, "host_left");
        }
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

  private onRoleSet(
    room: Room,
    host: ConnectedClient,
    targetId: string,
    role: Exclude<Role, "host">,
  ): void {
    void host;
    const updated = room.setRole(targetId, role);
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
      const readiness = room.readiness(msg.assetId);
      // Gate: require all non-failed nodes ready, or host proceeds anyway (skip slow)
      // Default: allow play; host UI can check readiness first
      room.currentAssetId = msg.assetId;
      room.transportPlaying = true;
      room.transportPositionMs = msg.positionMs;
      room.transportAnchorHostMs = msg.hostTimeMs;
      void readiness;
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
    this.onLeave(room, client);
  }
}
