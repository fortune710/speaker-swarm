import { createHash } from "node:crypto";
import { createWriteStream } from "node:fs";
import { mkdir, rename, rm } from "node:fs/promises";
import { join } from "node:path";
import { finished } from "node:stream/promises";
import type { ServerConfig } from "../config";

export interface AssetWriteResult {
  path: string;
  sha256: string;
  bytes: number;
}

export interface AssetWriteError {
  error: string;
  status: 400 | 413;
}

/**
 * Pluggable blob backend for room audio assets.
 *
 * `DiskAssetBlobStore` is the default. For S3/R2, implement this interface
 * with multipart/presigned uploads — see docs/asset-blob-store.md.
 */
export interface AssetBlobStore {
  /**
   * Stream `body` to storage while incrementally hashing and enforcing
   * `maxBytes`. Never buffers the full file in RAM.
   */
  writeFromStream(opts: {
    roomCode: string;
    assetId: string;
    body: ReadableStream<Uint8Array>;
    maxBytes: number;
  }): Promise<AssetWriteResult | AssetWriteError>;

  open(path: string): ReturnType<typeof Bun.file>;

  delete(path: string): Promise<void>;
}

async function closeStream(stream: ReturnType<typeof createWriteStream>): Promise<void> {
  if (stream.destroyed || stream.closed) return;
  await new Promise<void>((resolve) => {
    stream.once("close", () => resolve());
    stream.destroy();
    // In case 'close' already fired
    setTimeout(() => resolve(), 50);
  });
}

export class DiskAssetBlobStore implements AssetBlobStore {
  constructor(private readonly assetDir: string) {}

  static fromConfig(config: ServerConfig): DiskAssetBlobStore {
    return new DiskAssetBlobStore(config.assetDir);
  }

  async writeFromStream(opts: {
    roomCode: string;
    assetId: string;
    body: ReadableStream<Uint8Array>;
    maxBytes: number;
  }): Promise<AssetWriteResult | AssetWriteError> {
    const dir = join(this.assetDir, opts.roomCode);
    await mkdir(dir, { recursive: true });
    const finalPath = join(dir, opts.assetId);
    const tempPath = `${finalPath}.partial`;

    const hash = createHash("sha256");
    let bytes = 0;
    const fileStream = createWriteStream(tempPath);

    const cleanupPartial = async () => {
      await closeStream(fileStream);
      await rm(tempPath, { force: true });
    };

    try {
      const reader = opts.body.getReader();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        if (!value || value.byteLength === 0) continue;

        bytes += value.byteLength;
        if (bytes > opts.maxBytes) {
          await reader.cancel().catch(() => undefined);
          await cleanupPartial();
          return {
            error: `Asset exceeds ${opts.maxBytes} byte cap`,
            status: 413,
          };
        }

        hash.update(value);
        const chunk = Buffer.from(value);
        const ok = fileStream.write(chunk);
        if (!ok) {
          await new Promise<void>((resolve, reject) => {
            const onDrain = () => {
              fileStream.off("error", onError);
              resolve();
            };
            const onError = (err: Error) => {
              fileStream.off("drain", onDrain);
              reject(err);
            };
            fileStream.once("drain", onDrain);
            fileStream.once("error", onError);
          });
        }
      }

      fileStream.end();
      await finished(fileStream);

      await rename(tempPath, finalPath);
      return {
        path: finalPath,
        sha256: hash.digest("hex"),
        bytes,
      };
    } catch (err) {
      await cleanupPartial();
      const message = err instanceof Error ? err.message : "Upload failed";
      return { error: message, status: 400 };
    }
  }

  open(path: string): ReturnType<typeof Bun.file> {
    return Bun.file(path);
  }

  async delete(path: string): Promise<void> {
    await rm(path, { force: true });
  }
}
