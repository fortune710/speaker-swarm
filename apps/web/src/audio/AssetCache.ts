import { PROTOCOL_VERSION } from "@swarm/core";
import type { SignalingClient } from "../signaling/SignalingClient";
import { AudioEngine } from "./AudioEngine";

interface CacheEntry {
  buffer: AudioBuffer;
  bytes: number;
  decodeMs: number;
}

/**
 * fetch → decodeAudioData → memory cache with size cap.
 */
export class AssetCache {
  private cache = new Map<string, CacheEntry>();
  private totalBytes = 0;

  constructor(
    private readonly maxBytes = 64 * 1024 * 1024,
    private readonly engine: AudioEngine = AudioEngine.get(),
  ) {}

  async load(
    assetId: string,
    url: string,
    client?: SignalingClient,
  ): Promise<AudioBuffer> {
    const hit = this.cache.get(assetId);
    if (hit) return hit.buffer;

    const t0 = performance.now();
    try {
      const res = await fetch(url);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const bytes = await res.arrayBuffer();
      const buffer = await this.engine.ctx.decodeAudioData(bytes.slice(0));
      const decodeMs = performance.now() - t0;
      this.insert(assetId, { buffer, bytes: bytes.byteLength, decodeMs });
      client?.send({
        type: "asset.ready",
        assetId,
        decodeMs,
        bytes: bytes.byteLength,
      });
      return buffer;
    } catch (err) {
      client?.send({
        type: "asset.failed",
        assetId,
        reason: err instanceof Error ? err.message : String(err),
      });
      throw err;
    }
  }

  private insert(assetId: string, entry: CacheEntry): void {
    while (this.totalBytes + entry.bytes > this.maxBytes && this.cache.size > 0) {
      const first = this.cache.keys().next().value as string;
      const old = this.cache.get(first)!;
      this.totalBytes -= old.bytes;
      this.cache.delete(first);
    }
    this.cache.set(assetId, entry);
    this.totalBytes += entry.bytes;
  }

  get(assetId: string): AudioBuffer | undefined {
    return this.cache.get(assetId)?.buffer;
  }
}

void PROTOCOL_VERSION;
