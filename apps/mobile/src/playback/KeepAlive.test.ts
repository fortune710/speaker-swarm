/// <reference types="bun" />
import { describe, expect, test } from "bun:test";

import { FakeTimers } from "./FakeTimers";
import { KeepAlive } from "./KeepAlive";

function setup() {
  const timers = new FakeTimers();
  let stale = 0;
  const keepAlive = new KeepAlive({
    timers,
    now: () => timers.now,
    silenceMs: 20_000,
    checkEveryMs: 5_000,
    onStale: () => stale++,
  });
  return { timers, keepAlive, stale: () => stale };
}

describe("KeepAlive", () => {
  test("reports a stale connection after 20 s without any server message", () => {
    const t = setup();
    t.keepAlive.start();
    t.timers.advance(19_999);
    expect(t.stale()).toBe(0);
    t.timers.advance(5_000);
    expect(t.stale()).toBe(1);
  });

  test("any message resets the silence window", () => {
    const t = setup();
    t.keepAlive.start();
    t.timers.advance(15_000);
    t.keepAlive.touch();
    t.timers.advance(15_000);
    expect(t.stale()).toBe(0);
    t.timers.advance(10_000);
    expect(t.stale()).toBe(1);
  });

  test("no reconnect storm: after reporting, a full silence window must pass again", () => {
    const t = setup();
    t.keepAlive.start();
    t.timers.advance(25_000); // reported at 20 s
    expect(t.stale()).toBe(1);
    t.timers.advance(14_000); // 39 s: only 19 s since the report
    expect(t.stale()).toBe(1);
    t.timers.advance(6_000); // 45 s: a full window has passed again
    expect(t.stale()).toBe(2);
  });

  test("stop cancels checking; start twice does not double up", () => {
    const t = setup();
    t.keepAlive.start();
    t.keepAlive.start();
    expect(t.timers.pendingCount()).toBe(1);
    t.keepAlive.stop();
    t.timers.advance(120_000);
    expect(t.stale()).toBe(0);
    expect(t.timers.pendingCount()).toBe(0);
  });

  test("starting counts as hearing from the server, so a fresh join is not instantly stale", () => {
    const t = setup();
    t.timers.advance(60_000);
    t.keepAlive.start();
    t.timers.advance(10_000);
    expect(t.stale()).toBe(0);
  });
});
