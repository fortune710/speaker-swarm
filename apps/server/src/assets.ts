import { mkdir, readdir, stat, unlink } from "node:fs/promises";
import { join } from "node:path";
import type { AssetBlobStore } from "./assets/blobStore";
import { DiskAssetBlobStore } from "./assets/blobStore";
import type { ServerConfig } from "./config";
import type { Room, RoomAsset } from "./Room";
import type { StateStore } from "./store/types";
import { randomId } from "./tokens";

export { DiskAssetBlobStore } from "./assets/blobStore";
export type { AssetBlobStore, AssetWriteResult, AssetWriteError } from "./assets/blobStore";

const ALLOWED_MIME = new Set([
  "audio/mpeg",
  "audio/mp3",
  "audio/wav",
  "audio/wave",
  "audio/x-wav",
  "audio/flac",
  "audio/ogg",
  "audio/webm",
  "audio/mp4",
  "audio/aac",
]);

export function isAllowedAssetMime(mime: string): boolean {
  return ALLOWED_MIME.has(mime);
}

export async function ensureAssetDirs(config: ServerConfig): Promise<void> {
  await mkdir(config.assetDir, { recursive: true });
  await mkdir(join(import.meta.dir, "../public/assets"), { recursive: true });
}

export function createAssetBlobStore(config: ServerConfig): AssetBlobStore {
  return DiskAssetBlobStore.fromConfig(config);
}

/**
 * Stream an upload body to the blob store, hash incrementally, and
 * persist durable asset metadata via StateStore. Never buffers the
 * full file with `arrayBuffer()`.
 */
export async function saveRoomAsset(
  room: Room,
  config: ServerConfig,
  body: ReadableStream<Uint8Array>,
  mime: string,
  blobStore: AssetBlobStore = createAssetBlobStore(config),
  store?: StateStore,
): Promise<RoomAsset | { error: string; status: 400 | 413 }> {
  if (!ALLOWED_MIME.has(mime)) {
    return { error: `Unsupported MIME type: ${mime}`, status: 400 };
  }

  if (!body) {
    return { error: "Missing request body", status: 400 };
  }

  const assetId = randomId(12);
  const written = await blobStore.writeFromStream({
    roomCode: room.code,
    assetId,
    body,
    maxBytes: config.maxAssetBytes,
  });

  if ("error" in written) {
    return written;
  }

  const asset: RoomAsset = {
    assetId,
    path: written.path,
    mime,
    sha256: written.sha256,
    bytes: written.bytes,
    createdAt: Date.now(),
  };

  room.assets.set(assetId, asset);
  room.currentAssetId = assetId;

  if (store) {
    await store.putAsset(room.code, asset, config.assetTtlMs);
    await store.patchRoom(
      room.code,
      { currentAssetId: assetId, lastActivityMs: room.lastActivityMs },
      config.idleTimeoutMs,
    );
  }

  return asset;
}

/** Sweep asset files by mtime independently of live rooms. */
export async function cleanupExpiredAssets(
  _rooms: Room[],
  config: ServerConfig,
  blobStore?: AssetBlobStore,
  store?: StateStore,
): Promise<void> {
  const now = Date.now();
  const blobs = blobStore ?? createAssetBlobStore(config);

  try {
    const roomDirs = await readdir(config.assetDir);
    for (const code of roomDirs) {
      const dir = join(config.assetDir, code);
      let s;
      try {
        s = await stat(dir);
      } catch {
        continue;
      }
      if (!s.isDirectory()) continue;
      const files = await readdir(dir);
      for (const file of files) {
        const path = join(dir, file);
        try {
          const fs = await stat(path);
          if (now - fs.mtimeMs > config.assetTtlMs) {
            await blobs.delete(path);
            if (store) {
              // file name is assetId (or assetId.partial)
              const assetId = file.endsWith(".partial")
                ? file.slice(0, -".partial".length)
                : file;
              await store.deleteAsset(code, assetId);
            }
          }
        } catch {
          // ignore
        }
      }
    }
  } catch {
    // ignore missing root
  }

  // Also drop in-memory refs for live rooms
  for (const room of _rooms) {
    for (const [id, asset] of room.assets) {
      if (now - asset.createdAt > config.assetTtlMs) {
        room.assets.delete(id);
        if (store) await store.deleteAsset(room.code, id);
      }
    }
  }
}

/** Best-effort delete of all blobs for a closed room. */
export async function purgeRoomAssets(
  room: Room,
  blobStore: AssetBlobStore,
): Promise<void> {
  for (const asset of room.assets.values()) {
    await blobStore.delete(asset.path);
    try {
      await unlink(asset.path);
    } catch {
      // ignore
    }
  }
  room.assets.clear();
}
