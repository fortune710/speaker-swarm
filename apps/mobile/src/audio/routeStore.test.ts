/// <reference types="bun" />
import { describe, expect, test } from "bun:test";

import type { AudioRouteInfo } from "../../modules/swarm-audio";
import { classifyRoute, resolveOutputLatencyMs, RouteStore } from "./routeStore";

const android = (...outputs: [string, string][]): AudioRouteInfo => ({
  platform: "android",
  outputs: outputs.map(([name, type]) => ({ name, type })),
});
const ios = (...outputs: [string, string][]): AudioRouteInfo => ({
  platform: "ios",
  outputs: outputs.map(([name, type]) => ({ name, type })),
});

describe("classifyRoute", () => {
  test("Android device types", () => {
    expect(classifyRoute(android(["Speaker", "2"]))).toEqual({ name: "Speaker", kind: "speaker" });
    expect(classifyRoute(android(["JBL Flip 6", "8"]))).toEqual({ name: "JBL Flip 6", kind: "bluetooth" });
    expect(classifyRoute(android(["Buds", "7"]))).toMatchObject({ kind: "bluetooth" });
    expect(classifyRoute(android(["Buds LE", "26"]))).toMatchObject({ kind: "bluetooth" });
    expect(classifyRoute(android(["Headset", "3"]))).toMatchObject({ kind: "wired" });
    expect(classifyRoute(android(["USB", "11"]))).toMatchObject({ kind: "wired" });
    expect(classifyRoute(android(["Hdmi", "9"]))).toMatchObject({ kind: "other" });
  });

  test("iOS port types", () => {
    expect(classifyRoute(ios(["Speaker", "Speaker"]))).toEqual({ name: "Speaker", kind: "speaker" });
    expect(classifyRoute(ios(["JBL Flip 6", "BluetoothA2DPOutput"]))).toEqual({
      name: "JBL Flip 6",
      kind: "bluetooth",
    });
    expect(classifyRoute(ios(["Buds", "BluetoothLE"]))).toMatchObject({ kind: "bluetooth" });
    expect(classifyRoute(ios(["Buds", "BluetoothHFP"]))).toMatchObject({ kind: "bluetooth" });
    expect(classifyRoute(ios(["Headphones", "Headphones"]))).toMatchObject({ kind: "wired" });
    expect(classifyRoute(ios(["TV", "AirPlay"]))).toMatchObject({ kind: "other" });
  });

  test("bluetooth wins when several outputs are active; no outputs is an unknown route", () => {
    expect(classifyRoute(android(["Speaker", "2"], ["Box", "8"]))).toMatchObject({ name: "Box", kind: "bluetooth" });
    expect(classifyRoute(android())).toEqual({ name: "No output", kind: "other" });
  });
});

function setup(initial: AudioRouteInfo, latency: number | null = null) {
  let current = initial;
  let listener: ((r: AudioRouteInfo) => void) | null = null;
  let lat = latency;
  const lost: string[] = [];
  const store = new RouteStore({
    source: {
      getRouteInfo: () => current,
      getOutputLatencyMs: () => lat,
      onRouteChanged(l) {
        listener = l;
        return () => void (listener = null);
      },
    },
    onBluetoothLost: (name) => lost.push(name),
  });
  const seen: ReturnType<RouteStore["getSnapshot"]>[] = [];
  store.subscribe((s) => seen.push(s));
  store.start();
  return {
    store,
    seen,
    lost,
    change(next: AudioRouteInfo, latencyMs: number | null = lat) {
      current = next;
      lat = latencyMs;
      listener?.(next);
    },
    hasListener: () => listener !== null,
  };
}

describe("RouteStore", () => {
  test("starts from the current route without prompting", () => {
    const t = setup(android(["Speaker", "2"]));
    expect(t.store.getSnapshot()).toMatchObject({
      route: { name: "Speaker", kind: "speaker" },
      needsRecalibration: false,
    });
  });

  test("a route event updates the snapshot immediately (well inside 1 s)", () => {
    const t = setup(android(["Speaker", "2"]));
    t.change(android(["JBL Flip 6", "8"]), 180);
    expect(t.store.getSnapshot().route).toEqual({ name: "JBL Flip 6", kind: "bluetooth" });
    expect(t.store.getSnapshot().reportedLatencyMs).toBe(180);
  });

  test("identical consecutive routes are de-duplicated (no extra notifications)", () => {
    const t = setup(android(["Speaker", "2"]));
    const before = t.seen.length;
    t.change(android(["Speaker", "2"]));
    t.change(android(["Speaker", "2"]));
    expect(t.seen.length).toBe(before);
  });

  test("connecting a Bluetooth speaker asks for recalibration", () => {
    const t = setup(android(["Speaker", "2"]));
    t.change(android(["JBL Flip 6", "8"]));
    expect(t.store.getSnapshot().needsRecalibration).toBe(true);
  });

  test("switching between two Bluetooth devices asks again, leaving Bluetooth too", () => {
    const t = setup(android(["A", "8"]));
    t.change(android(["B", "8"]));
    expect(t.store.getSnapshot().needsRecalibration).toBe(true);
    t.store.dismissRecalibration();
    t.change(android(["Speaker", "2"]));
    expect(t.store.getSnapshot().needsRecalibration).toBe(true);
  });

  test("non-Bluetooth changes never prompt", () => {
    const t = setup(android(["Speaker", "2"]));
    t.change(android(["Headset", "3"]));
    t.change(android(["Speaker", "2"]));
    expect(t.store.getSnapshot().needsRecalibration).toBe(false);
  });

  test("dismiss and accept both clear the prompt; accept reports that the user wants to recalibrate", () => {
    const t = setup(android(["Speaker", "2"]));
    t.change(android(["Box", "8"]));
    t.store.dismissRecalibration();
    expect(t.store.getSnapshot().needsRecalibration).toBe(false);
    t.change(android(["Box 2", "8"]));
    expect(t.store.acceptRecalibration()).toBe(true);
    expect(t.store.getSnapshot().needsRecalibration).toBe(false);
    expect(t.store.acceptRecalibration()).toBe(false);
  });

  test("a Bluetooth speaker that disappears notifies once, without throwing", () => {
    const t = setup(android(["Box", "8"]));
    t.change(android(["Speaker", "2"]));
    expect(t.lost).toEqual(["Box"]);
    t.change(android(["Speaker", "2"]));
    expect(t.lost).toEqual(["Box"]);
  });

  test("a failing subscriber cannot break the store", () => {
    const t = setup(android(["Speaker", "2"]));
    t.store.subscribe(() => {
      throw new Error("bad listener");
    });
    expect(() => t.change(android(["Box", "8"]))).not.toThrow();
  });

  test("stop unsubscribes from native events", () => {
    const t = setup(android(["Speaker", "2"]));
    expect(t.hasListener()).toBe(true);
    t.store.stop();
    expect(t.hasListener()).toBe(false);
  });
});

describe("resolveOutputLatencyMs", () => {
  test("the acoustic measurement overrides the OS-reported value", () => {
    expect(resolveOutputLatencyMs({ reportedMs: 180, acousticMs: 212 })).toBe(212);
  });
  test("falls back to the reported value, then to zero", () => {
    expect(resolveOutputLatencyMs({ reportedMs: 180, acousticMs: null })).toBe(180);
    expect(resolveOutputLatencyMs({ reportedMs: null, acousticMs: null })).toBe(0);
  });
  test("ignores non-finite and negative values", () => {
    expect(resolveOutputLatencyMs({ reportedMs: Number.NaN, acousticMs: -5 })).toBe(0);
  });
});
