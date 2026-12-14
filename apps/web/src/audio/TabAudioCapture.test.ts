import { describe, expect, test } from "bun:test";
import {
  TabAudioCapture,
  TabCaptureError,
  detectTabCaptureSupport,
  type CaptureEnv,
  type EndReason,
} from "./TabAudioCapture";

const CHROME = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36";
const EDGE = `${CHROME} Edg/126.0.0.0`;
const FIREFOX = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10.15; rv:127.0) Gecko/20100101 Firefox/127.0";
const SAFARI = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Safari/605.1.15";
const IOS = "Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1";
const ANDROID = "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Mobile Safari/537.36";

const env = (o: Partial<CaptureEnv> = {}): CaptureEnv => ({
  userAgent: CHROME,
  isSecureContext: true,
  hasGetDisplayMedia: true,
  ...o,
});

describe("detectTabCaptureSupport", () => {
  test("Chrome and Edge on desktop are supported", () => {
    expect(detectTabCaptureSupport(env())).toEqual({ supported: true });
    expect(detectTabCaptureSupport(env({ userAgent: EDGE }))).toEqual({ supported: true });
  });

  test("other Chromium browsers (Brave/Opera report Chrome) are supported", () => {
    expect(detectTabCaptureSupport(env({ userAgent: `${CHROME} OPR/110.0.0.0` })).supported).toBe(true);
  });

  test("Firefox and Safari get a clear explanation naming a supported browser", () => {
    for (const [ua, reason] of [
      [FIREFOX, "firefox"],
      [SAFARI, "safari"],
    ] as const) {
      const r = detectTabCaptureSupport(env({ userAgent: ua }));
      expect(r.supported).toBe(false);
      if (!r.supported) {
        expect(r.reason).toBe(reason);
        expect(r.message).toMatch(/Chrome|Edge/);
        expect(r.message.length).toBeGreaterThan(30);
      }
    }
  });

  test("phones cannot share tab audio at all", () => {
    for (const ua of [IOS, ANDROID]) {
      const r = detectTabCaptureSupport(env({ userAgent: ua, hasGetDisplayMedia: false }));
      expect(r.supported).toBe(false);
    }
  });

  test("an insecure context is reported as such", () => {
    const r = detectTabCaptureSupport(env({ isSecureContext: false }));
    expect(r).toMatchObject({ supported: false, reason: "insecure-context" });
  });

  test("a Chromium UA without getDisplayMedia is unsupported, not a crash", () => {
    expect(detectTabCaptureSupport(env({ hasGetDisplayMedia: false }))).toMatchObject({
      supported: false,
      reason: "no-getdisplaymedia",
    });
  });
});

// ───────────── fakes ─────────────
class FakeTrack {
  readyState: "live" | "ended" = "live";
  stopped = 0;
  private listeners = new Map<string, Set<() => void>>();
  constructor(
    readonly kind: "audio" | "video",
    private readonly settings: Record<string, unknown> = {},
  ) {}
  addEventListener(type: string, fn: () => void) {
    if (!this.listeners.has(type)) this.listeners.set(type, new Set());
    this.listeners.get(type)!.add(fn);
  }
  removeEventListener(type: string, fn: () => void) {
    this.listeners.get(type)?.delete(fn);
  }
  stop() {
    this.stopped++;
    this.readyState = "ended";
  }
  getSettings() {
    return this.settings;
  }
  /** Browser-initiated end (user clicked "Stop sharing"). */
  endFromBrowser() {
    this.readyState = "ended";
    for (const fn of this.listeners.get("ended") ?? []) fn();
  }
}

class FakeStream {
  constructor(readonly tracks: FakeTrack[]) {}
  getTracks() {
    return this.tracks;
  }
  getAudioTracks() {
    return this.tracks.filter((t) => t.kind === "audio");
  }
  getVideoTracks() {
    return this.tracks.filter((t) => t.kind === "video");
  }
}

function setup(opts: {
  tracks?: FakeTrack[];
  reject?: { name: string };
  env?: Partial<CaptureEnv>;
  noMediaDevices?: boolean;
}) {
  const calls: unknown[] = [];
  const ended: EndReason[] = [];
  const stream = new FakeStream(
    opts.tracks ?? [new FakeTrack("video", { displaySurface: "browser" }), new FakeTrack("audio", { displaySurface: "browser" })],
  );
  const cap = new TabAudioCapture({
    mediaDevices: opts.noMediaDevices
      ? undefined
      : {
          getDisplayMedia: async (c: unknown) => {
            calls.push(c);
            if (opts.reject) throw Object.assign(new Error(opts.reject.name), { name: opts.reject.name });
            return stream as unknown as MediaStream;
          },
        },
    env: env(opts.env),
    onEnded: (r) => ended.push(r),
  });
  return { cap, calls, ended, stream };
}

describe("TabAudioCapture", () => {
  test("returns an audio-only stream, drops video, and asks the browser not to offer our own tab", async () => {
    const { cap, calls, stream } = setup({});
    const r = await cap.start();
    expect(r.surface).toBe("browser");
    expect(r.feedbackRisk).toBe(false);
    expect(cap.active).toBe(true);
    expect(stream.getVideoTracks()[0]!.stopped).toBe(1);
    expect(stream.getAudioTracks()[0]!.stopped).toBe(0);
    const c = calls[0] as Record<string, unknown>;
    expect(c.audio).toMatchObject({
      echoCancellation: false,
      noiseSuppression: false,
      autoGainControl: false,
      suppressLocalAudioPlayback: true,
    });
    expect(c.selfBrowserSurface).toBe("exclude");
    expect(c.suppressLocalAudioPlayback).toBeUndefined(); // an audio-track constraint, not a top-level option
    expect(c.video).toBeTruthy();
  });

  test("sharing without ticking 'share tab audio' is a clear, actionable error and releases the capture", async () => {
    const { cap, stream } = setup({ tracks: [new FakeTrack("video", { displaySurface: "browser" })] });
    const err = await cap.start().catch((e) => e);
    expect(err).toBeInstanceOf(TabCaptureError);
    expect(err.code).toBe("no-audio-track");
    expect(err.message).toMatch(/share tab audio|Also share/i);
    expect(stream.getVideoTracks()[0]!.stopped).toBeGreaterThan(0);
    expect(cap.active).toBe(false);
  });

  test("a window or screen share warns about feedback", async () => {
    for (const surface of ["window", "monitor"] as const) {
      const { cap } = setup({ tracks: [new FakeTrack("video", { displaySurface: surface }), new FakeTrack("audio", { displaySurface: surface })] });
      const r = await cap.start();
      expect(r.surface).toBe(surface);
      expect(r.feedbackRisk).toBe(true);
      expect(r.warning).toMatch(/feedback|echo|own/i);
    }
  });

  test("unknown surface is tolerated", async () => {
    const { cap } = setup({ tracks: [new FakeTrack("video"), new FakeTrack("audio")] });
    expect((await cap.start()).surface).toBe("unknown");
  });

  test("the user dismissing the picker maps to permission-denied", async () => {
    const { cap } = setup({ reject: { name: "NotAllowedError" } });
    const err = await cap.start().catch((e) => e);
    expect(err.code).toBe("permission-denied");
    expect(cap.active).toBe(false);
  });

  test("other browser failures are reported, not swallowed", async () => {
    expect((await setup({ reject: { name: "NotSupportedError" } }).cap.start().catch((e) => e)).code).toBe("unsupported");
    expect((await setup({ reject: { name: "SomethingElse" } }).cap.start().catch((e) => e)).code).toBe("failed");
  });

  test("unsupported environments never call getDisplayMedia", async () => {
    const { cap, calls } = setup({ env: { userAgent: FIREFOX } });
    expect((await cap.start().catch((e) => e)).code).toBe("unsupported");
    const none = setup({ noMediaDevices: true });
    expect((await none.cap.start().catch((e) => e)).code).toBe("unsupported");
    expect(calls.length).toBe(0);
  });

  test("clicking the browser's 'Stop sharing' ends the source exactly once", async () => {
    const { cap, ended, stream } = setup({});
    await cap.start();
    stream.getAudioTracks()[0]!.endFromBrowser();
    stream.getAudioTracks()[0]!.endFromBrowser();
    expect(ended).toEqual(["source-ended"]);
    expect(cap.active).toBe(false);
    cap.stop();
    expect(ended).toEqual(["source-ended"]);
  });

  test("closing the shared tab (video track ends first) also ends the source once", async () => {
    const t = [new FakeTrack("video", { displaySurface: "browser" }), new FakeTrack("audio", { displaySurface: "browser" })];
    const { cap, ended } = setup({ tracks: t });
    await cap.start();
    t[1]!.endFromBrowser();
    expect(ended).toEqual(["source-ended"]);
  });

  test("stop() from the app releases the tracks and reports host-stopped once", async () => {
    const { cap, ended, stream } = setup({});
    await cap.start();
    cap.stop();
    cap.stop();
    expect(ended).toEqual(["host-stopped"]);
    expect(stream.getAudioTracks()[0]!.stopped).toBe(1);
    expect(cap.active).toBe(false);
  });

  test("starting again replaces the previous capture cleanly", async () => {
    const { cap, ended, stream } = setup({});
    await cap.start();
    await cap.start();
    expect(stream.getAudioTracks()[0]!.stopped).toBeGreaterThan(0);
    expect(ended.length).toBeLessThanOrEqual(1);
    expect(cap.active).toBe(true);
  });
});
