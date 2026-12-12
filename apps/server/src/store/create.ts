import { RedisClient } from "bun";
import type { ServerConfig } from "../config";
import { MemoryStateStore } from "./memory";
import { RedisStateStore } from "./redis";
import type { RedisCommands } from "./redisCommands";
import type { StateStore } from "./types";

/**
 * Create the durable metadata store.
 * - No `REDIS_URL` → MemoryStateStore (zero-config dev/CI)
 * - `REDIS_URL` set → RedisStateStore via Bun's RedisClient
 */
export function createStateStore(config: ServerConfig): StateStore {
  if (!config.redisUrl) {
    return new MemoryStateStore();
  }

  const client = new RedisClient(config.redisUrl);
  // Bun RedisClient already matches RedisCommands for the methods we use.
  return new RedisStateStore({
    redis: client as unknown as RedisCommands,
    keyPrefix: config.redisKeyPrefix,
  });
}

export type { StateStore } from "./types";
export { MemoryStateStore } from "./memory";
export { RedisStateStore } from "./redis";
export { MemoryRedis } from "./redisCommands";
