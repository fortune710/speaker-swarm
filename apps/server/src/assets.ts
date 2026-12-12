import { createHash } from "node:crypto";
import { mkdir, unlink, writeFile, readdir, stat } from "node:fs/promises";
import { join } from "node:path";
import type { ServerConfig } from "./config";
import type { Room, RoomAsset } from "./Room";
import { randomId } from "./tokens";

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

export async function ensureAssetDirs(config: ServerConfig): Promise<void> {
  await mkdir(config.assetDir, { recursive: true });
  await mkdir(join(import.meta.dir, "../public/assets"), { recursive: true });
}

export async function saveRoomAsset(
  room: Room,
  config: ServerConfig,
  body: ArrayBuffer,
  mime: string,
): Promise<RoomAsset | { error: string }> {
  if (!ALLOWED_MIME.has(mime)) {
    return { error: `Unsupported MIME type: ${mime}` };
  }
  if (body.byteLength > config.maxAssetBytes) {
    return { error: `Asset exceeds ${config.maxAssetBytes} byte cap` };
  }
  const sha256 = createHash("sha256").update(Buffer.from(body)).digest("hex");
  const assetId = randomId(12);
  const dir = join(config.assetDir, room.code);
  await mkdir(dir, { recursive: true });
  const path = join(dir, `${assetId}`);
  await writeFile(path, Buffer.from(body));
  const asset: RoomAsset = {
    assetId,
    path,
    mime,
    sha256,
    bytes: body.byteLength,
    createdAt: Date.now(),
  };
  room.assets.set(assetId, asset);
  room.currentAssetId = assetId;
  return asset;
}

/** Sweep asset files by mtime independently of live rooms. */
export async function cleanupExpiredAssets(
  _rooms: Room[],
  config: ServerConfig,
): Promise<void> {
  const now = Date.now();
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
            await unlink(path);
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
      }
    }
  }
}
