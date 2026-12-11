export interface ServerConfig {
  port: number;
  host: string;
  joinTokenSecret: string;
  joinTokenTtlMs: number;
  resumeGraceMs: number;
  idleTimeoutMs: number;
  maxNodes: number;
  maxMessageBytes: number;
  rateLimitPerSec: number;
  heartbeatIntervalMs: number;
  assetTtlMs: number;
  maxAssetBytes: number;
  assetDir: string;
  /** When set, durable room metadata uses RedisStateStore. */
  redisUrl?: string;
  /** Redis key prefix (default `swarm:`). */
  redisKeyPrefix: string;
}

export function loadConfig(env: Record<string, string | undefined> = process.env): ServerConfig {
  return {
    port: Number(env.PORT ?? 8787),
    host: env.HOST ?? "0.0.0.0",
    joinTokenSecret: env.JOIN_TOKEN_SECRET ?? "swarm-dev-secret-change-me",
    joinTokenTtlMs: Number(env.JOIN_TOKEN_TTL_MS ?? 24 * 60 * 60 * 1000),
    resumeGraceMs: Number(env.RESUME_GRACE_MS ?? 15_000),
    idleTimeoutMs: Number(env.IDLE_TIMEOUT_MS ?? 30 * 60 * 1000),
    maxNodes: Number(env.MAX_NODES ?? 30),
    maxMessageBytes: Number(env.MAX_MESSAGE_BYTES ?? 64 * 1024),
    rateLimitPerSec: Number(env.RATE_LIMIT_PER_SEC ?? 60),
    heartbeatIntervalMs: Number(env.HEARTBEAT_INTERVAL_MS ?? 15_000),
    assetTtlMs: Number(env.ASSET_TTL_MS ?? 60 * 60 * 1000),
    maxAssetBytes: Number(env.MAX_ASSET_BYTES ?? 50 * 1024 * 1024),
    assetDir: env.ASSET_DIR ?? `${import.meta.dir}/../.data/assets`,
    redisUrl: env.REDIS_URL || undefined,
    redisKeyPrefix: env.REDIS_KEY_PREFIX ?? "swarm:",
  };
}

/** Monotonic server time in milliseconds. */
export function serverNowMs(): number {
  return Number(Bun.nanoseconds()) / 1e6;
}
