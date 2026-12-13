/// <reference types="bun" />
import { describe, expect, test } from "bun:test";

import { ScheduleResolver } from "./ScheduleResolver";

/** host = local + offset */
function makeClock(offset = 5000) {
  const clock = {
    offset,
    hostToLocal: (h: number) => h - clock.offset,
    localToHost: (l: number) => l + clock.offset,
  };
  return clock;
}

function setup(offset = 5000) {
  const clock = makeClock(offset);
  const resolver = new ScheduleResolver({ clock });
  return { clock, resolver };
}

const NOW = 10_000; // local ms

const play = (hostTimeMs: number, positionMs = 0, assetId = "a1") =>
  ({ type: "transport.play", assetId, hostTimeMs, positionMs }) as const;
const pause = (hostTimeMs: number, positionMs: number) =>
  ({ type: "transport.pause", hostTimeMs, positionMs }) as const;
const seek = (hostTimeMs: number, positionMs: number) =>
  ({ type: "transport.seek", hostTimeMs, positionMs }) as const;
const state = (
  playing: boolean,
  assetId: string | null,
  positionMs: number,
  hostTimeMs: number,
) => ({ type: "transport.state", playing, assetId, positionMs, hostTimeMs }) as const;

describe("ScheduleResolver: idle", () => {
  test("nothing received means idle", () => {
    const { resolver } = setup();
    expect(resolver.resolve({ nowLocalMs: NOW })).toEqual({ kind: "idle" });
  });

  test("reset returns to idle", () => {
    const { resolver } = setup();
    resolver.markAssetReady("a1");
    resolver.apply(play(15_400, 0), NOW);
    resolver.reset();
    expect(resolver.resolve({ nowLocalMs: NOW })).toEqual({ kind: "idle" });
  });
});

describe("ScheduleResolver: scheduled play", () => {
  test("future host time starts at the mapped local time, at the commanded position", () => {
    const { resolver } = setup();
    resolver.markAssetReady("a1");
    resolver.apply(play(15_400, 2000), NOW); // host 15_400 = local 10_400
    expect(resolver.resolve({ nowLocalMs: NOW })).toEqual({
      kind: "start",
      assetId: "a1",
      startAtLocalMs: 10_400,
      delayMs: 400,
      positionMs: 2000,
    });
  });

  test("host time in the past starts immediately at position plus elapsed (late)", () => {
    const { resolver } = setup();
    resolver.markAssetReady("a1");
    resolver.apply(play(14_000, 2000), NOW); // local 9_000, 1000 ms ago
    expect(resolver.resolve({ nowLocalMs: NOW })).toMatchObject({
      kind: "start",
      startAtLocalMs: NOW,
      delayMs: 0,
      positionMs: 3000,
    });
  });

  test("output latency: start earlier when scheduled, look ahead when late", () => {
    const { resolver } = setup();
    resolver.markAssetReady("a1");
    resolver.apply(play(15_400, 2000), NOW);
    expect(resolver.resolve({ nowLocalMs: NOW, outputLatencyMs: 20 })).toMatchObject({
      startAtLocalMs: 10_380,
      delayMs: 380,
      positionMs: 2000,
    });
    resolver.apply(play(14_000, 2000), NOW);
    expect(resolver.resolve({ nowLocalMs: NOW, outputLatencyMs: 20 })).toMatchObject({
      delayMs: 0,
      positionMs: 3020,
    });
  });

  test("latency larger than the lead never produces a negative delay", () => {
    const { resolver } = setup();
    resolver.markAssetReady("a1");
    resolver.apply(play(15_050, 0), NOW);
    const plan = resolver.resolve({ nowLocalMs: NOW, outputLatencyMs: 200 });
    expect(plan).toMatchObject({ kind: "start", delayMs: 0 });
  });

  test("re-evaluating later moves the position forward, never back to the start", () => {
    const { resolver } = setup();
    resolver.markAssetReady("a1");
    resolver.apply(play(14_000, 0), NOW);
    expect(resolver.resolve({ nowLocalMs: NOW })).toMatchObject({ positionMs: 1000 });
    expect(resolver.resolve({ nowLocalMs: NOW + 2000 })).toMatchObject({ positionMs: 3000 });
  });

  test("a clock offset change between scheduling and firing is picked up on re-resolve", () => {
    const { resolver, clock } = setup();
    resolver.markAssetReady("a1");
    resolver.apply(play(15_400, 0), NOW);
    expect(resolver.resolve({ nowLocalMs: NOW })).toMatchObject({ startAtLocalMs: 10_400 });
    clock.offset = 4950; // estimate improved by 50 ms
    expect(resolver.resolve({ nowLocalMs: NOW })).toMatchObject({
      startAtLocalMs: 10_450,
      delayMs: 450,
    });
  });

  test("two plays in a row: the latest wins", () => {
    const { resolver } = setup();
    resolver.markAssetReady("a1");
    resolver.apply(play(15_400, 0), NOW);
    resolver.apply(play(16_000, 500), NOW);
    expect(resolver.resolve({ nowLocalMs: NOW })).toMatchObject({
      startAtLocalMs: 11_000,
      positionMs: 500,
    });
  });
});

describe("ScheduleResolver: assets", () => {
  test("waits for the asset, then starts at the current position (not 0)", () => {
    const { resolver } = setup();
    resolver.apply(play(14_000, 0), NOW); // play arrives before asset is ready
    expect(resolver.resolve({ nowLocalMs: NOW })).toEqual({ kind: "wait-asset", assetId: "a1" });
    resolver.markAssetReady("a1");
    expect(resolver.resolve({ nowLocalMs: NOW + 3000 })).toMatchObject({
      kind: "start",
      delayMs: 0,
      positionMs: 4000,
    });
  });

  test("a different asset being ready does not satisfy the command", () => {
    const { resolver } = setup();
    resolver.markAssetReady("other");
    resolver.apply(play(15_400, 0, "a1"), NOW);
    expect(resolver.resolve({ nowLocalMs: NOW })).toEqual({ kind: "wait-asset", assetId: "a1" });
  });

  test("a failed asset resolves to failed, not an endless wait", () => {
    const { resolver } = setup();
    resolver.apply(play(15_400, 0), NOW);
    resolver.markAssetFailed("a1");
    expect(resolver.resolve({ nowLocalMs: NOW })).toEqual({ kind: "failed", assetId: "a1" });
  });

  test("clearing an asset makes the node wait for it again", () => {
    const { resolver } = setup();
    resolver.markAssetReady("a1");
    resolver.apply(play(15_400, 0), NOW);
    resolver.clearAsset("a1");
    expect(resolver.resolve({ nowLocalMs: NOW })).toMatchObject({ kind: "wait-asset" });
  });
});

describe("ScheduleResolver: pause and seek", () => {
  test("pause in the future holds at the commanded position after the delay", () => {
    const { resolver } = setup();
    resolver.markAssetReady("a1");
    resolver.apply(play(14_000, 0), NOW);
    resolver.apply(pause(17_000, 8000), NOW); // local 12_000
    expect(resolver.resolve({ nowLocalMs: NOW })).toEqual({
      kind: "hold",
      assetId: "a1",
      atLocalMs: 12_000,
      delayMs: 2000,
      positionMs: 8000,
    });
  });

  test("pause already due holds immediately", () => {
    const { resolver } = setup();
    resolver.markAssetReady("a1");
    resolver.apply(play(14_000, 0), NOW);
    resolver.apply(pause(14_500, 500), NOW);
    expect(resolver.resolve({ nowLocalMs: NOW })).toMatchObject({
      kind: "hold",
      delayMs: 0,
      positionMs: 500,
    });
  });

  test("seek while paused parks at the new position", () => {
    const { resolver } = setup();
    resolver.markAssetReady("a1");
    resolver.apply(play(14_000, 0), NOW);
    resolver.apply(pause(14_500, 500), NOW);
    resolver.apply(seek(14_600, 30_000), NOW);
    expect(resolver.resolve({ nowLocalMs: NOW })).toMatchObject({
      kind: "hold",
      positionMs: 30_000,
    });
  });

  test("seek while playing jumps to the position and keeps playing", () => {
    const { resolver } = setup();
    resolver.markAssetReady("a1");
    resolver.apply(play(14_000, 0), NOW);
    resolver.apply(seek(15_400, 20_000), NOW); // local 10_400
    expect(resolver.resolve({ nowLocalMs: NOW })).toMatchObject({
      kind: "start",
      startAtLocalMs: 10_400,
      positionMs: 20_000,
    });
  });
});

describe("ScheduleResolver: transport.state snapshots (late joiner)", () => {
  test("playing snapshot lands on the live position", () => {
    const { resolver } = setup();
    resolver.markAssetReady("a1");
    resolver.apply(state(true, "a1", 5000, 12_000), NOW); // anchor local 7_000, 3000 ms ago
    expect(resolver.resolve({ nowLocalMs: NOW })).toMatchObject({
      kind: "start",
      delayMs: 0,
      positionMs: 8000,
    });
  });

  test("paused snapshot holds at its position", () => {
    const { resolver } = setup();
    resolver.markAssetReady("a1");
    resolver.apply(state(false, "a1", 5000, 12_000), NOW);
    expect(resolver.resolve({ nowLocalMs: NOW })).toMatchObject({
      kind: "hold",
      positionMs: 5000,
    });
  });

  test("snapshot with no asset and not playing is idle", () => {
    const { resolver } = setup();
    resolver.apply(state(false, null, 0, 12_000), NOW);
    expect(resolver.resolve({ nowLocalMs: NOW })).toEqual({ kind: "idle" });
  });

  test("playing snapshot with an unloaded asset waits for it", () => {
    const { resolver } = setup();
    resolver.apply(state(true, "a1", 5000, 12_000), NOW);
    expect(resolver.resolve({ nowLocalMs: NOW })).toEqual({ kind: "wait-asset", assetId: "a1" });
  });
});

describe("ScheduleResolver: edge cases", () => {
  test("position past the end resolves to ended", () => {
    const { resolver } = setup();
    resolver.markAssetReady("a1");
    resolver.apply(play(14_000, 4500), NOW); // 5500 ms now
    expect(resolver.resolve({ nowLocalMs: NOW, durationMs: 5000 })).toEqual({
      kind: "ended",
      assetId: "a1",
      positionMs: 5000,
    });
  });

  test("zero or unknown duration never reports ended", () => {
    const { resolver } = setup();
    resolver.markAssetReady("a1");
    resolver.apply(play(14_000, 4500), NOW);
    expect(resolver.resolve({ nowLocalMs: NOW, durationMs: 0 })).toMatchObject({ kind: "start" });
    expect(resolver.resolve({ nowLocalMs: NOW, durationMs: null })).toMatchObject({
      kind: "start",
    });
  });

  test("without a confident clock, playing waits for the clock instead of guessing", () => {
    const { resolver } = setup();
    resolver.markAssetReady("a1");
    resolver.apply(play(15_400, 2000), NOW);
    expect(resolver.resolve({ nowLocalMs: NOW, clockConfident: false })).toEqual({
      kind: "wait-clock",
      assetId: "a1",
    });
    expect(resolver.resolve({ nowLocalMs: NOW, clockConfident: true })).toMatchObject({
      kind: "start",
    });
  });

  test("a snapshot that arrives before the clock syncs does not resolve to a bogus position", () => {
    // Unsynced clock: host time maps to nonsense, so the "elapsed" time is enormous.
    const { resolver, clock } = setup(0);
    clock.offset = 1.7e12;
    resolver.markAssetReady("a1");
    resolver.apply(state(true, "a1", 1000, -1921), NOW);
    expect(resolver.resolve({ nowLocalMs: NOW, durationMs: 60_000, clockConfident: false })).toEqual({
      kind: "wait-clock",
      assetId: "a1",
    });
  });

  test("a hold does not depend on the clock: it parks at once", () => {
    const { resolver } = setup();
    resolver.markAssetReady("a1");
    resolver.apply(state(false, "a1", 5000, 99_999_999), NOW);
    expect(resolver.resolve({ nowLocalMs: NOW, clockConfident: false })).toMatchObject({
      kind: "hold",
      delayMs: 0,
      positionMs: 5000,
    });
  });

  test("non-finite numbers are ignored", () => {
    const { resolver } = setup();
    expect(resolver.apply(play(Number.NaN, 0), NOW)).toBe(false);
    expect(resolver.apply(play(15_400, Number.POSITIVE_INFINITY), NOW)).toBe(false);
    expect(resolver.resolve({ nowLocalMs: NOW })).toEqual({ kind: "idle" });
  });

  test("a start absurdly far in the future (bad clock or bad host) is rejected", () => {
    const { resolver } = setup();
    expect(resolver.apply(play(NOW + 5000 + 60_000, 0), NOW)).toBe(false);
    expect(resolver.apply(play(15_400, 0), NOW)).toBe(true);
  });

  test("negative positions clamp to 0", () => {
    const { resolver } = setup();
    resolver.markAssetReady("a1");
    resolver.apply(play(15_400, -500), NOW);
    expect(resolver.resolve({ nowLocalMs: NOW })).toMatchObject({ positionMs: 0 });
  });

  test("pause or seek before any play is ignored (nothing loaded)", () => {
    const { resolver } = setup();
    resolver.apply(pause(15_000, 100), NOW);
    resolver.apply(seek(15_000, 100), NOW);
    expect(resolver.resolve({ nowLocalMs: NOW })).toEqual({ kind: "idle" });
  });
});

describe("ScheduleResolver.expectedPositionMs", () => {
  test("is the timeline position at a local time (for the drift loop)", () => {
    const { resolver } = setup();
    resolver.markAssetReady("a1");
    resolver.apply(play(14_000, 2000), NOW); // anchor host 14_000
    expect(resolver.expectedPositionMs(NOW)).toBe(3000); // host 15_000
    expect(resolver.expectedPositionMs(NOW + 500)).toBe(3500);
  });

  test("while held it is the parked position", () => {
    const { resolver } = setup();
    resolver.apply(play(14_000, 0), NOW);
    resolver.apply(pause(14_500, 500), NOW);
    expect(resolver.expectedPositionMs(NOW + 9000)).toBe(500);
  });
});
