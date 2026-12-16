import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { LiveHostSession } from "./LiveHostSession";
import { energyBus } from "./energyBus";
import type { SignalingClient } from "../signaling/SignalingClient";

const g = globalThis as Record<string, unknown>;
const saved: Record<string, unknown> = {};
const KEYS = ["window", "AudioContext", "AudioWorkletNode"] as const;

class FakeCtx {
  static all: FakeCtx[] = [];
  static addModule: () => Promise<void> = async () => {};
  closed = false;
  currentTime = 0;
  audioWorklet = { addModule: () => FakeCtx.addModule() };
  constructor() {
    FakeCtx.all.push(this);
  }
  createMediaStreamSource() {
    return { connect() {}, disconnect() {} };
  }
  async close() {
    this.closed = true;
  }
}
class FakeNode {
  port = { onmessage: null as unknown };
  disconnect() {}
}

function fakeStream() {
  const stopped = { n: 0 };
  const audio = {
    stop: () => stopped.n++,
    addEventListener() {},
    removeEventListener() {},
    getSettings: () => ({ displaySurface: "browser" }),
  };
  const stream = { getAudioTracks: () => [audio], getVideoTracks: () => [], getTracks: () => [audio] };
  return { stream, stopped };
}

function setup(opts: { sendThrows?: boolean } = {}) {
  const sent: unknown[] = [];
  const fs = fakeStream();
  Object.defineProperty(globalThis.navigator, "mediaDevices", {
    configurable: true,
    value: { getDisplayMedia: async () => fs.stream },
  });
  const client = {
    send: (m: unknown) => {
      if (opts.sendThrows) throw new Error("socket closed");
      sent.push(m);
    },
    sendBinary: async () => {},
    onMessage: () => () => {},
  } as unknown as SignalingClient;
  const session = new LiveHostSession(client);
  return { session, sent, fs };
}

beforeEach(() => {
  for (const k of KEYS) saved[k] = g[k];
  FakeCtx.all = [];
  FakeCtx.addModule = async () => {};
  g.window = { isSecureContext: true };
  g.AudioContext = FakeCtx;
  g.AudioWorkletNode = FakeNode;
});
afterEach(() => {
  for (const k of KEYS) g[k] = saved[k];
});

const chromeUa = () => {
  Object.defineProperty(globalThis.navigator, "userAgent", {
    configurable: true,
    value: "Mozilla/5.0 Chrome/126.0 Safari/537.36",
  });
};

describe("LiveHostSession tab startup", () => {
  test("a worklet load failure releases the capture and the audio context and reports the error", async () => {
    chromeUa();
    const { session, fs } = setup();
    FakeCtx.addModule = async () => {
      throw new Error("module 404");
    };
    await session.startTab();
    let st: { live: boolean; error?: string } = { live: true };
    session.subscribe((s) => (st = s));
    expect(st.live).toBe(false);
    expect(st.error).toContain("module 404");
    expect(fs.stopped.n).toBeGreaterThan(0);
    expect(FakeCtx.all.every((c) => c.closed)).toBe(true);
  });

  test("dispose() while the worklet module loads announces nothing and keeps nothing", async () => {
    chromeUa();
    const { session, sent, fs } = setup();
    let open!: () => void;
    FakeCtx.addModule = () => new Promise<void>((r) => (open = r));
    const started = session.startTab();
    for (let i = 0; i < 5; i++) await Promise.resolve();
    session.dispose();
    open();
    await started;
    expect(sent.some((m) => (m as { type: string }).type === "stream.start")).toBe(false);
    expect(fs.stopped.n).toBeGreaterThan(0);
    expect(FakeCtx.all.every((c) => c.closed)).toBe(true);
  });

  test("a second startTab() while one is in flight does not start another capture graph", async () => {
    chromeUa();
    const { session } = setup();
    let open!: () => void;
    FakeCtx.addModule = () => new Promise<void>((r) => (open = r));
    const a = session.startTab();
    for (let i = 0; i < 5; i++) await Promise.resolve();
    await session.startTab();
    open();
    await a;
    expect(FakeCtx.all).toHaveLength(1);
  });

  test("stop sharing still resets local state when the stop message cannot be sent", async () => {
    chromeUa();
    const t = setup();
    await t.session.startTab();
    let st: { live: boolean } = { live: false };
    t.session.subscribe((s) => (st = s));
    expect(st.live).toBe(true);
    // the socket dies, then the user stops sharing
    (t.session as unknown as { client: { send: () => void } }).client.send = () => {
      throw new Error("socket closed");
    };
    t.session.stop();
    expect(st.live).toBe(false);
    expect(FakeCtx.all.every((c) => c.closed)).toBe(true);
  });

  test("dispose() while native startup is pending publishes nothing live", async () => {
    chromeUa();
    const { session } = setup();
    const calls: string[] = [];
    let open!: () => void;
    const gate = new Promise<void>((r) => (open = r));
    (session as unknown as { native: unknown }).native = {
      start: async () => {
        await gate;
        return false; // NativeCapture reports cancelled once stop() ran
      },
      stop: async () => void calls.push("stop"),
    };
    let st: { live: boolean } = { live: false };
    session.subscribe((s) => (st = s));
    const started = session.startNative();
    session.dispose();
    open();
    await started;
    expect(st.live).toBe(false);
    expect(calls).toContain("stop");
  });

  test("an older native start that is superseded does not stop the newer one's capture or stream", async () => {
    chromeUa();
    const { session, sent } = setup();
    const calls: string[] = [];
    const gates: Array<() => void> = [];
    let n = 0;
    (session as unknown as { native: unknown }).native = {
      start: async () => {
        const i = n++;
        await new Promise<void>((r) => gates.push(r));
        return i === 1; // NativeCapture: the newer start completes, the older reports cancelled
      },
      stop: async () => void calls.push("stop"),
    };
    let st: { live: boolean } = { live: false };
    session.subscribe((s) => (st = s));
    const a = session.startNative();
    const b = session.startNative();
    gates.forEach((g) => g());
    await Promise.all([a, b]);
    expect(calls).not.toContain("stop");
    expect(st.live).toBe(true);
    const stops = sent.filter((m) => (m as { type: string }).type === "stream.stop");
    const starts = sent.filter((m) => (m as { type: string }).type === "stream.start");
    expect(starts).toHaveLength(2);
    expect(stops).toHaveLength(1); // only the first stream, ended by the second begin()
  });

  describe("the file energy tap's live flag (energyBus.liveSource)", () => {
    beforeEach(() => energyBus.clearLive());
    afterEach(() => energyBus.clearLive());
    
    const withNative = (session: LiveHostSession, start: () => Promise<boolean>) =>
      ((session as unknown as { native: unknown }).native = { start, stop: async () => {} });

    test("a native start marks the bus live before capture reports ready, and clears it when cancelled", async () => {
      chromeUa();
      const { session } = setup();
      let open!: () => void;
      const gate = new Promise<void>((r) => (open = r));
      withNative(session, async () => {
        await gate;
        return false;
      });
      const started = session.startNative();
      expect(energyBus.liveSource).toBe(true); // early level events are already guarded
      open();
      await started;
      expect(energyBus.liveSource).toBe(false);
    });

    test("a failed tab start leaves the bus not live", async () => {
      chromeUa();
      const { session } = setup();
      FakeCtx.addModule = async () => {
        throw new Error("module 404");
      };
      await session.startTab();
      expect(energyBus.liveSource).toBe(false);
    });

    test("disposing an active native capture clears the bus", async () => {
      chromeUa();
      const { session } = setup();
      withNative(session, async () => true);
      await session.startNative();
      expect(energyBus.liveSource).toBe(true);
      session.dispose();
      expect(energyBus.liveSource).toBe(false);
    });

    test("a level event that arrives before startup returns finds the bus already live", async () => {
      chromeUa();
      const { session } = setup();
      let liveAtLevel: boolean | undefined;
      (session as unknown as { native: unknown }).native = {
        start: async (cb: { onLevel: (l: { peakDb: number }) => void }) => {
          cb.onLevel({ peakDb: -6 }); // arrives before start() resolves
          liveAtLevel = energyBus.liveSource;
          return true;
        },
        stop: async () => {},
      };
      await session.startNative();
      expect(liveAtLevel).toBe(true);
    });

    test("disposing while native startup is pending leaves the bus not live once it settles", async () => {
      chromeUa();
      const { session } = setup();
      let open!: () => void;
      const gate = new Promise<void>((r) => (open = r));
      withNative(session, async () => {
        await gate;
        return false;
      });
      const started = session.startNative();
      session.dispose();
      expect(energyBus.liveSource).toBe(false);
      open();
      await started;
      expect(energyBus.liveSource).toBe(false);
    });

    test("an older native start that rejects does not clear a newer pending start's mark", async () => {
      chromeUa();
      const { session } = setup();
      const gates: Array<(fail: boolean) => void> = [];
      let n = 0;
      withNative(session, async () => {
        const i = n++;
        const fail = await new Promise<boolean>((r) => gates.push(r));
        if (i === 0 && fail) throw new Error("capture failed");
        return true;
      });
      const a = session.startNative();
      const b = session.startNative();
      gates[0]!(true);
      await a;
      expect(energyBus.liveSource).toBe(true);
      gates[1]!(false);
      await b;
      expect(energyBus.liveSource).toBe(true);
    });

    test("an older native start finishing does not clear a newer start's mark", async () => {
      chromeUa();
      const { session } = setup();
      const gates: Array<() => void> = [];
      let n = 0;
      withNative(session, async () => {
        const i = n++;
        await new Promise<void>((r) => gates.push(r));
        return i === 1 ? true : false;
      });
      const a = session.startNative();
      const b = session.startNative();
      gates[0]!(); // the older one finishes (cancelled) first
      await a;
      expect(energyBus.liveSource).toBe(true); // the newer one is still starting
      gates[1]!();
      await b;
      expect(energyBus.liveSource).toBe(true); // and now it is live
    });
  });
});
