/// <reference types="bun" />
import { describe, expect, test } from "bun:test";

import type { SwarmAudioEvents } from "../../modules/swarm-audio/src/SwarmAudio.types";
import { createFakeSwarmAudio } from "./fakeSwarmAudio";

describe("fake SwarmAudio native module", () => {
  test("delivers each event type to its subscribers with the typed payload", () => {
    const native = createFakeSwarmAudio();
    const seen: Array<[keyof SwarmAudioEvents, unknown]> = [];
    native.on("routeChanged", (p) => seen.push(["routeChanged", p]));
    native.on("micChunk", (p) => seen.push(["micChunk", p]));
    native.on("captureFrame", (p) => seen.push(["captureFrame", p]));
    native.on("nowPlayingChanged", (p) => seen.push(["nowPlayingChanged", p]));
    native.on("engineError", (p) => seen.push(["engineError", p]));

    const route = { platform: "android" as const, outputs: [{ name: "JBL Flip 6", type: "7" }] };
    native.emit("routeChanged", route);
    native.emit("engineError", { message: "AudioTrack init failed" });

    expect(seen).toEqual([
      ["routeChanged", route],
      ["engineError", { message: "AudioTrack init failed" }],
    ]);
  });

  test("unsubscribe stops delivery and only affects that listener", () => {
    const native = createFakeSwarmAudio();
    const a: number[] = [];
    const b: number[] = [];
    const offA = native.on("micChunk", (p) => a.push(p.samples.length));
    native.on("micChunk", (p) => b.push(p.samples.length));

    native.emit("micChunk", { samples: new Float32Array(4), hostTimeMs: 10 });
    offA();
    native.emit("micChunk", { samples: new Float32Array(8), hostTimeMs: 30 });

    expect(a).toEqual([4]);
    expect(b).toEqual([4, 8]);
  });

  test("a throwing listener does not stop the others or the emitter", () => {
    const native = createFakeSwarmAudio();
    const got: string[] = [];
    native.on("engineError", () => {
      throw new Error("listener bug");
    });
    native.on("engineError", (p) => got.push(p.message));

    expect(() => native.emit("engineError", { message: "x" })).not.toThrow();
    expect(got).toEqual(["x"]);
  });

  test("route and latency reads are scriptable, and default to a built-in speaker", () => {
    const native = createFakeSwarmAudio();
    expect(native.getRouteInfo().outputs.length).toBeGreaterThan(0);
    expect(native.getOutputLatencyMs()).toBeNull();

    native.setOutputLatencyMs(142);
    native.setRoute({ platform: "ios", outputs: [{ name: "AirPods", type: "BluetoothA2DPOutput" }] });
    expect(native.getOutputLatencyMs()).toBe(142);
    expect(native.getRouteInfo().outputs[0]?.name).toBe("AirPods");
  });

  test("records calls to the sync-lock functions the app already uses", () => {
    const native = createFakeSwarmAudio();
    native.acquireSyncLocks();
    native.releaseSyncLocks();
    expect(native.calls).toEqual(["acquireSyncLocks", "releaseSyncLocks"]);
  });

  test("emitting with no subscribers is a no-op", () => {
    const native = createFakeSwarmAudio();
    expect(() => native.emit("captureFrame", { bytes: new Uint8Array(3840), hostTimeMs: 0 })).not.toThrow();
  });
});
