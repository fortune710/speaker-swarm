import { describe, expect, test, beforeEach } from "bun:test";
import { RedisStateStore } from "./redis";
import { MemoryRedis } from "./redisCommands";
import { TOMBSTONE_TTL_MS } from "./types";

describe("RedisStateStore (MemoryRedis double)", () => {
  let redis: MemoryRedis;
  let store: RedisStateStore;
  const prefix = "test:";

  beforeEach(() => {
    redis = new MemoryRedis();
    store = new RedisStateStore({ redis, keyPrefix: prefix });
  });

  test("key structure for room, nodes, resume, assets, tombstone", async () => {
    await store.putRoom(
      {
        code: "ABCD",
        joinToken: "tok",
        createdAt: 1,
        lastActivityMs: 1,
        hostNodeId: null,
        maxNodes: 30,
        throwAllowed: false,
        currentAssetId: null,
      },
      60_000,
    );

    expect(await redis.exists(store.keyOf.room("ABCD"))).toBe(1);
    expect(await redis.smembers(store.keyOf.rooms())).toContain("ABCD");

    await store.putNode("ABCD", {
      nodeId: "n1",
      role: "host",
      resumeToken: "r1",
      lastSeenMs: 1,
    });
    expect(await redis.hget(store.keyOf.nodes("ABCD"), "n1")).toContain("host");

    await store.putResume(
      "ABCD",
      "resume-tok",
      { nodeId: "n1", role: "host", expiresAt: Date.now() + 15_000 },
      15_000,
    );
    expect(await redis.exists(store.keyOf.resume("ABCD", "resume-tok"))).toBe(1);

    await store.putAsset(
      "ABCD",
      {
        assetId: "a1",
        path: "/tmp/a1",
        mime: "audio/mpeg",
        sha256: "abc",
        bytes: 10,
        createdAt: Date.now(),
      },
      3_600_000,
    );
    expect(await redis.exists(store.keyOf.asset("ABCD", "a1"))).toBe(1);
    expect(await redis.smembers(store.keyOf.assets("ABCD"))).toContain("a1");

    await store.putTombstone(
      { code: "ZZZZ", expiredAt: Date.now(), reason: "explicit" },
      TOMBSTONE_TTL_MS,
    );
    expect(await redis.exists(store.keyOf.tombstone("ZZZZ"))).toBe(1);
  });

  test("TTLs set on room, resume, asset, and tombstone keys", async () => {
    await store.putRoom(
      {
        code: "TTL1",
        joinToken: "t",
        createdAt: 1,
        lastActivityMs: 1,
        hostNodeId: null,
        maxNodes: 30,
        throwAllowed: false,
        currentAssetId: null,
      },
      30_000,
    );
    expect(await redis.ttl(store.keyOf.room("TTL1"))).toBeGreaterThan(0);
    expect(await redis.ttl(store.keyOf.room("TTL1"))).toBeLessThanOrEqual(30);

    await store.putResume(
      "TTL1",
      "rt",
      { nodeId: "n", role: "node", expiresAt: Date.now() + 5_000 },
      5_000,
    );
    const resumeTtl = await redis.ttl(store.keyOf.resume("TTL1", "rt"));
    expect(resumeTtl).toBeGreaterThan(0);
    expect(resumeTtl).toBeLessThanOrEqual(5);

    await store.putAsset(
      "TTL1",
      {
        assetId: "ax",
        path: "/x",
        mime: "audio/wav",
        sha256: "0",
        bytes: 1,
        createdAt: Date.now(),
      },
      60_000,
    );
    expect(await redis.ttl(store.keyOf.asset("TTL1", "ax"))).toBeLessThanOrEqual(60);

    await store.putTombstone(
      { code: "DEAD", expiredAt: Date.now(), reason: "idle" },
      TOMBSTONE_TTL_MS,
    );
    const tombTtl = await redis.ttl(store.keyOf.tombstone("DEAD"));
    expect(tombTtl).toBeGreaterThan(23 * 60 * 60);
  });

  test("takeResume returns pending once then null (atomic consume)", async () => {
    const expiresAt = Date.now() + 10_000;
    await store.putResume(
      "RSM1",
      "tok",
      { nodeId: "node-a", role: "controller", expiresAt },
      10_000,
    );
    const first = await store.takeResume("RSM1", "tok");
    expect(first?.nodeId).toBe("node-a");
    expect(first?.role).toBe("controller");
    const second = await store.takeResume("RSM1", "tok");
    expect(second).toBeNull();
  });

  test("expired resume token yields null", async () => {
    await store.putResume(
      "RSM2",
      "old",
      { nodeId: "n", role: "node", expiresAt: Date.now() - 1 },
      1,
    );
    // Force TTL expiry in MemoryRedis
    redis.nowMs = () => Date.now() + 5_000;
    expect(await store.takeResume("RSM2", "old")).toBeNull();
  });

  test("tombstone get/delete for ROOM_EXPIRED", async () => {
    await store.putTombstone(
      { code: "GONE", expiredAt: 42, reason: "host_left" },
      TOMBSTONE_TTL_MS,
    );
    const t = await store.getTombstone("GONE");
    expect(t?.reason).toBe("host_left");
    expect(t?.expiredAt).toBe(42);
    await store.deleteTombstone("GONE");
    expect(await store.getTombstone("GONE")).toBeNull();
  });

  test("asset metadata list/get/delete", async () => {
    const asset = {
      assetId: "song1",
      path: "/data/song1",
      mime: "audio/mpeg",
      sha256: "deadbeef",
      bytes: 2048,
      createdAt: Date.now(),
    };
    await store.putAsset("ROOM", asset, 3_600_000);
    expect(await store.getAsset("ROOM", "song1")).toEqual(asset);
    const listed = await store.listAssets("ROOM");
    expect(listed).toHaveLength(1);
    await store.deleteAsset("ROOM", "song1");
    expect(await store.getAsset("ROOM", "song1")).toBeNull();
    expect(await store.listAssets("ROOM")).toHaveLength(0);
  });

  test("touchRoom refreshes lastActivity and TTL", async () => {
    await store.putRoom(
      {
        code: "TCH1",
        joinToken: "t",
        createdAt: 1,
        lastActivityMs: 100,
        hostNodeId: null,
        maxNodes: 30,
        throwAllowed: false,
        currentAssetId: null,
      },
      10_000,
    );
    await store.touchRoom("TCH1", 999, 60_000);
    const room = await store.getRoom("TCH1");
    expect(room?.lastActivityMs).toBe(999);
    expect(await redis.ttl(store.keyOf.room("TCH1"))).toBeGreaterThan(10);
  });
});
