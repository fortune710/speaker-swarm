import { describe, expect, test, mock } from "bun:test";

describe("MicCapture stop semantics", () => {
  test("stops tracks to readyState ended within 500 ms (mocked getUserMedia)", async () => {
    const track = {
      readyState: "live" as string,
      stop() {
        this.readyState = "ended";
      },
      getSettings: () => ({
        echoCancellation: false,
        noiseSuppression: false,
        autoGainControl: false,
      }),
    };
    const stream = {
      getTracks: () => [track],
      getAudioTracks: () => [track],
    };

    const listeners = new Map<string, Set<() => void>>();
    const fakeTarget = {
      addEventListener: (type: string, fn: () => void) => {
        if (!listeners.has(type)) listeners.set(type, new Set());
        listeners.get(type)!.add(fn);
      },
      removeEventListener: (type: string, fn: () => void) => {
        listeners.get(type)?.delete(fn);
      },
      visibilityState: "visible",
    };

    (globalThis as unknown as { window: typeof fakeTarget }).window = fakeTarget;
    (globalThis as unknown as { document: typeof fakeTarget }).document = fakeTarget;
    (globalThis as unknown as {
      navigator: { mediaDevices: { getUserMedia: (c: unknown) => Promise<unknown> } };
    }).navigator = {
      mediaDevices: {
        getUserMedia: mock(async () => stream),
      },
    };

    const { MicCapture } = await import("./MicCapture");
    const mic = new MicCapture();
    const result = await mic.start();
    expect(result.constraintsHonored).toBe(true);
    expect(track.readyState).toBe("live");
    mic.stop();
    const t0 = Date.now();
    while (track.readyState !== "ended" && Date.now() - t0 < 500) {
      await Bun.sleep(10);
    }
    expect(track.readyState).toBe("ended");
    expect(Date.now() - t0).toBeLessThanOrEqual(500);
  });
});
