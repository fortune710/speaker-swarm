/// <reference types="bun" />
import { describe, expect, test } from "bun:test";

import { advertUuid, BLE_UUID_PREFIX, hashRoomCode, parseAdvertUuid, resolveCodeFromHash } from "./ble";

describe("BLE advert payload", () => {
  test("is one service UUID: a fixed Swarm prefix plus a 32-bit hash of the room code", () => {
    const uuid = advertUuid("AB2C");
    expect(uuid.startsWith(BLE_UUID_PREFIX)).toBe(true);
    expect(uuid).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
    expect(parseAdvertUuid(uuid)).toBe(hashRoomCode("AB2C"));
  });

  test("privacy: nothing about the device or person can be in the payload", () => {
    // The whole advertisement is the UUID string: the only variable bits are the 8 hash hex digits.
    const a = advertUuid("AB2C");
    const variable = a.slice(BLE_UUID_PREFIX.length);
    expect(variable).toMatch(/^[0-9a-f]{8}$/);
    expect(a.length).toBe(36);
  });

  test("different codes give different hashes; the same code is stable and case-insensitive", () => {
    expect(hashRoomCode("AB2C")).toBe(hashRoomCode("ab2c"));
    expect(hashRoomCode("AB2C")).not.toBe(hashRoomCode("AB2D"));
  });

  test("a UUID that is not ours is not parsed", () => {
    expect(parseAdvertUuid("0000180f-0000-1000-8000-00805f9b34fb")).toBeNull();
    expect(parseAdvertUuid("nonsense")).toBeNull();
  });

  test("uppercase UUIDs from the OS parse the same", () => {
    expect(parseAdvertUuid(advertUuid("AB2C").toUpperCase())).toBe(hashRoomCode("AB2C"));
  });

  test("resolve finds the room code behind a hash, and null for an unknown hash", () => {
    expect(resolveCodeFromHash(hashRoomCode("K7M2"))).toBe("K7M2");
    expect(resolveCodeFromHash(hashRoomCode("AB2C"))).toBe("AB2C");
    // A hash no valid code produces: 4-char codes cover ~0.9M of 4.3B values.
    const none = [0, 1, 2, 3].map((n) => resolveCodeFromHash(0xffff_ff00 + n)).filter(Boolean);
    expect(none.length).toBeLessThanOrEqual(1);
  });
});
