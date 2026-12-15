/// <reference types="bun" />
import { describe, expect, test } from "bun:test";

import { createSyncLocks } from "./syncLocks";

function setup(platform = "android") {
  const calls: string[] = [];
  const native = {
    failAcquire: false,
    failRelease: false,
    acquireSyncLocks() {
      calls.push("acquire");
      if (this.failAcquire) throw new Error("no wake lock permission");
    },
    releaseSyncLocks() {
      calls.push("release");
      if (this.failRelease) throw new Error("already released");
    },
  };
  const warnings: string[] = [];
  const locks = createSyncLocks({ native, platform, warn: (m) => warnings.push(m) });
  return { calls, native, locks, warnings };
}

describe("sync locks (wake lock + Wi-Fi lock)", () => {
  test("not held before audio is playing", () => {
    const t = setup();
    for (const s of ["idle", "loading", "ready"] as const) t.locks.update(s);
    expect(t.calls).toEqual([]);
    expect(t.locks.isHeld).toBe(false);
  });

  test("acquired once when playback starts, however many updates follow", () => {
    const t = setup();
    t.locks.update("playing");
    t.locks.update("playing");
    t.locks.update("playing");
    expect(t.calls).toEqual(["acquire"]);
    expect(t.locks.isHeld).toBe(true);
  });

  test("kept while paused or interrupted so the node stays in sync and connected", () => {
    const t = setup();
    t.locks.update("playing");
    t.locks.update("interrupted");
    t.locks.update("ready");
    t.locks.update("playing");
    expect(t.calls).toEqual(["acquire"]);
  });

  test("released when playback errors or the room goes idle", () => {
    const t = setup();
    t.locks.update("playing");
    t.locks.update("error");
    expect(t.calls).toEqual(["acquire", "release"]);
    t.locks.update("playing");
    t.locks.update("idle");
    expect(t.calls).toEqual(["acquire", "release", "acquire", "release"]);
  });

  test("dispose releases, and is safe to repeat", () => {
    const t = setup();
    t.locks.update("playing");
    t.locks.dispose();
    t.locks.dispose();
    expect(t.calls).toEqual(["acquire", "release"]);
    t.locks.update("playing"); // ignored after dispose
    expect(t.calls).toEqual(["acquire", "release"]);
  });

  test("dispose without ever acquiring does not call the native module", () => {
    const t = setup();
    t.locks.dispose();
    expect(t.calls).toEqual([]);
  });

  test("a failing acquire is reported, not thrown, and retried on the next update", () => {
    const t = setup();
    t.native.failAcquire = true;
    expect(() => t.locks.update("playing")).not.toThrow();
    expect(t.locks.isHeld).toBe(false);
    expect(t.warnings).toHaveLength(1);
    t.native.failAcquire = false;
    t.locks.update("playing");
    expect(t.locks.isHeld).toBe(true);
  });

  test("a failing release is swallowed and the locks count as released", () => {
    const t = setup();
    t.locks.update("playing");
    t.native.failRelease = true;
    expect(() => t.locks.update("error")).not.toThrow();
    expect(t.locks.isHeld).toBe(false);
  });

  test("does nothing on iOS", () => {
    const t = setup("ios");
    t.locks.update("playing");
    t.locks.dispose();
    expect(t.calls).toEqual([]);
    expect(t.locks.isHeld).toBe(false);
  });
});
