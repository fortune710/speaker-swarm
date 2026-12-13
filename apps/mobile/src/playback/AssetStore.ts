import type { PlayerPort } from "./PlayerPort";

export type AssetLoadResult =
  | { ok: true; decodeMs: number; bytes: number }
  | { ok: false; reason: string };

export interface AssetStoreOptions {
  /** Builds an empty player (usually `createPlayerPort().port`). */
  createPlayer: () => PlayerPort;
  /** Local clock in ms, used to time decodes. */
  now: () => number;
  /** How many loaded assets to keep before evicting the least recently used. */
  maxAssets?: number;
}

interface Entry {
  url: string;
  player: PlayerPort;
  result: { ok: true; decodeMs: number; bytes: number };
  lastUsed: number;
}

/**
 * Loads each room asset once into its own player. Concurrent requests for the
 * same asset share one download, the active asset is never evicted, and a
 * dispose while a download is in flight discards its result.
 */
export class AssetStore {
  private entries = new Map<string, Entry>();
  private inflight = new Map<string, { url: string; promise: Promise<AssetLoadResult> }>();
  private active: string | null = null;
  private tick = 0;
  private epoch = 0;
  private readonly maxAssets: number;

  constructor(private readonly opts: AssetStoreOptions) {
    this.maxAssets = opts.maxAssets ?? 3;
  }

  get(assetId: string): PlayerPort | undefined {
    const entry = this.entries.get(assetId);
    if (!entry) return undefined;
    entry.lastUsed = ++this.tick;
    return entry.player;
  }

  setActive(assetId: string | null): void {
    this.active = assetId;
  }

  load(assetId: string, url: string, info: { bytes?: number } = {}): Promise<AssetLoadResult> {
    const cached = this.entries.get(assetId);
    if (cached && cached.url === url) {
      cached.lastUsed = ++this.tick;
      return Promise.resolve(cached.result);
    }
    const pending = this.inflight.get(assetId);
    if (pending && pending.url === url) return pending.promise;

    if (cached) this.release(assetId); // same id, new url: replace

    const promise = this.doLoad(assetId, url, info.bytes ?? 0).finally(() => {
      if (this.inflight.get(assetId)?.promise === promise) this.inflight.delete(assetId);
    });
    this.inflight.set(assetId, { url, promise });
    return promise;
  }

  release(assetId: string): void {
    const entry = this.entries.get(assetId);
    if (!entry) return;
    this.entries.delete(assetId);
    entry.player.dispose();
  }

  disposeAll(): void {
    this.epoch++;
    for (const id of [...this.entries.keys()]) this.release(id);
    this.inflight.clear();
    this.active = null;
  }

  private async doLoad(assetId: string, url: string, bytes: number): Promise<AssetLoadResult> {
    const epoch = this.epoch;
    const player = this.opts.createPlayer();
    let reason = "Failed to load audio";
    player.onError((e) => {
      reason = e.message;
    });
    const started = this.opts.now();
    const ok = await player.load(url, { downloadFirst: true, keepAudioSessionActive: true });
    if (!ok || epoch !== this.epoch) {
      player.dispose();
      return { ok: false, reason: ok ? "Asset store was disposed" : reason };
    }
    const result = { ok: true as const, decodeMs: this.opts.now() - started, bytes };
    this.entries.set(assetId, { url, player, result, lastUsed: ++this.tick });
    this.evict(assetId);
    return result;
  }

  private evict(justLoaded: string): void {
    while (this.entries.size > this.maxAssets) {
      let oldest: [string, Entry] | null = null;
      for (const pair of this.entries) {
        if (pair[0] === this.active || pair[0] === justLoaded) continue;
        if (!oldest || pair[1].lastUsed < oldest[1].lastUsed) oldest = pair;
      }
      if (!oldest) return;
      this.release(oldest[0]);
    }
  }
}
