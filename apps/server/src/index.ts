import { PROTOCOL_VERSION } from "@swarm/core";
import { join } from "node:path";
import {
  cleanupExpiredAssets,
  createAssetBlobStore,
  ensureAssetDirs,
  saveRoomAsset,
} from "./assets";
import type { AssetBlobStore } from "./assets/blobStore";
import { loadConfig, serverNowMs } from "./config";
import type { ServerWebSocketLike } from "./Room";
import { RoomRegistry } from "./RoomRegistry";
import { MessageRouter } from "./router";
import { createStateStore } from "./store/create";
import type { StateStore } from "./store/types";
import { coreSmoke } from "@swarm/core";

export interface SwarmServer {
  port: number;
  stop: () => void;
  registry: RoomRegistry;
  url: string;
  store: StateStore;
  blobStore: AssetBlobStore;
}

export async function startServer(
  overrides: Partial<ReturnType<typeof loadConfig>> & {
    store?: StateStore;
    blobStore?: AssetBlobStore;
  } = {},
): Promise<SwarmServer> {
  const { store: storeOverride, blobStore: blobOverride, ...configOverrides } = overrides;
  const config = { ...loadConfig(), ...configOverrides };
  await ensureAssetDirs(config);

  // Smoke: core imports cleanly in server
  if (coreSmoke() !== "swarm-core-ok") {
    throw new Error("core smoke failed");
  }

  const store = storeOverride ?? createStateStore(config);
  const blobStore = blobOverride ?? createAssetBlobStore(config);
  const registry = new RoomRegistry(config, store);
  const router = new MessageRouter(registry, config);

  const staticDemoDir = join(import.meta.dir, "../public/assets");

  if (config.redisUrl) {
    console.log(
      `[server] StateStore=redis prefix=${config.redisKeyPrefix} url=${config.redisUrl.replace(/:[^:@/]+@/, ":***@")}`,
    );
  } else {
    console.log("[server] StateStore=memory (set REDIS_URL for Redis)");
  }

  const server = Bun.serve<{ nodeId?: string; roomCode?: string }>({
    port: config.port,
    hostname: config.host,
    idleTimeout: 120,
    fetch(req, srv) {
      const url = new URL(req.url);

      if (url.pathname === "/healthz") {
        return Response.json({
          ok: true,
          v: PROTOCOL_VERSION,
          nowMs: serverNowMs(),
        });
      }

      if (url.pathname === "/ws") {
        const upgraded = srv.upgrade(req, {
          data: { nodeId: undefined, roomCode: undefined },
        });
        if (!upgraded) {
          return new Response("WebSocket upgrade failed", { status: 400 });
        }
        return undefined as unknown as Response;
      }

      // Static demo assets
      if (url.pathname.startsWith("/assets/")) {
        const id = url.pathname.slice("/assets/".length);
        const file = Bun.file(join(staticDemoDir, id));
        return new Response(file, {
          headers: {
            "Cache-Control": "public, max-age=31536000, immutable",
          },
        });
      }

      // Room asset upload (streamed — never buffers full body in RAM)
      if (url.pathname.match(/^\/rooms\/[A-Z0-9]{4}\/assets$/) && req.method === "POST") {
        return handleUpload(req, url, registry, config, blobStore, store);
      }

      // Room asset fetch
      const assetMatch = url.pathname.match(
        /^\/rooms\/([A-Z2-9]{4})\/assets\/([^/]+)$/,
      );
      if (assetMatch && req.method === "GET") {
        const code = assetMatch[1]!;
        const assetId = assetMatch[2]!;
        const room = registry.get(code);
        const asset = room?.assets.get(assetId);
        if (!asset) return new Response("Not found", { status: 404 });
        return new Response(blobStore.open(asset.path), {
          headers: {
            "Content-Type": asset.mime,
            "Cache-Control": "private, max-age=3600",
            ETag: asset.sha256,
          },
        });
      }

      return new Response("speaker-swarm signaling", { status: 200 });
    },
    websocket: {
      open(ws) {
        try {
          // @ts-expect-error bun socket option
          ws.raw?.setNoDelay?.(true);
        } catch {
          // optional
        }
        void ws;
      },
      message(ws, message) {
        router.handleRaw(ws as unknown as ServerWebSocketLike, message as string | Buffer);
      },
      close(ws) {
        router.onSocketClose(ws as unknown as ServerWebSocketLike);
      },
      perMessageDeflate: false,
      maxPayloadLength: config.maxMessageBytes,
    },
  });

  // Prefer TCP noDelay on underlying server if available
  try {
    // Bun may expose this differently; best-effort
    (server as unknown as { ref?: () => void }).ref?.();
  } catch {
    // ignore
  }

  const sweepTimer = setInterval(() => {
    void (async () => {
      const closed = await registry.sweep();
      for (const room of closed) {
        room.broadcast({
          v: PROTOCOL_VERSION,
          type: "room.closed",
          code: room.code,
          reason: "idle",
        });
      }
      await cleanupExpiredAssets(registry.all(), config, blobStore, store);
    })();
  }, 10_000);

  const heartbeatTimer = setInterval(() => {
    for (const room of registry.all()) {
      room.broadcast({ v: PROTOCOL_VERSION, type: "pong" });
    }
  }, config.heartbeatIntervalMs);

  console.log(`[server] listening on http://${config.host}:${server.port}`);
  console.log(`[server] ws://localhost:${server.port}/ws`);

  const port = server.port;
  if (port === undefined) {
    throw new Error("Server failed to bind a port");
  }

  return {
    port,
    url: `http://localhost:${port}`,
    registry,
    store,
    blobStore,
    stop: () => {
      clearInterval(sweepTimer);
      clearInterval(heartbeatTimer);
      server.stop(true);
      void registry.dispose();
    },
  };
}

async function handleUpload(
  req: Request,
  url: URL,
  registry: RoomRegistry,
  config: ReturnType<typeof loadConfig>,
  blobStore: AssetBlobStore,
  store: StateStore,
): Promise<Response> {
  void config;
  const parts = url.pathname.split("/");
  const code = parts[2]!;
  const room = registry.get(code);
  if (!room) return Response.json({ error: "ROOM_NOT_FOUND" }, { status: 404 });

  // Host-only: require the live host's nodeId + resumeToken headers.
  const nodeId = req.headers.get("x-swarm-node-id") ?? "";
  const resumeToken = req.headers.get("x-swarm-resume-token") ?? "";
  const hostId = room.getHostId();
  const host = hostId ? room.get(hostId) : undefined;
  if (
    !host ||
    host.role !== "host" ||
    host.nodeId !== nodeId ||
    host.resumeToken !== resumeToken
  ) {
    return Response.json({ error: "FORBIDDEN" }, { status: 403 });
  }

  const mime = req.headers.get("content-type") ?? "application/octet-stream";
  if (!req.body) {
    return Response.json({ error: "Missing request body" }, { status: 400 });
  }

  const result = await saveRoomAsset(room, config, req.body, mime, blobStore, store);
  if ("error" in result) {
    const status = "status" in result ? result.status : 400;
    return Response.json({ error: result.error }, { status });
  }

  room.broadcast({
    v: PROTOCOL_VERSION,
    type: "asset.load",
    assetId: result.assetId,
    url: `/rooms/${code}/assets/${result.assetId}`,
    sha256: result.sha256,
    mime: result.mime,
    bytes: result.bytes,
  });

  return Response.json({
    assetId: result.assetId,
    sha256: result.sha256,
    bytes: result.bytes,
    url: `/rooms/${code}/assets/${result.assetId}`,
  });
}

if (import.meta.main) {
  await startServer();
}
