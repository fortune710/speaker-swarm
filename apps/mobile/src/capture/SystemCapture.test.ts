/// <reference types="bun" />
import { beforeEach, describe, expect, test } from "bun:test";

import { SystemCapture, type CaptureApi, type CaptureHandlers, type CaptureState } from "./SystemCapture";

function fakeApi() {
  let onFrame: ((b: Uint8Array, nativeMs: number) => void) | null = null;
  let onState: ((s: CaptureState) => void) | null = null;
  let onError: ((m: string) => void) | null = null;
  let onWarning: ((m: string) => void) | null = null;
  const calls: string[] = [];
  let supported = true;
  let release: (() => void) | null = null;
  let hold = false;
  const api: CaptureApi = {
    supported: () => supported,
    async start() {
      calls.push("start");
      if (hold) await new Promise<void>((r) => (release = r));
    },
    async stop() {
      calls.push("stop");
    },
    nowMs: () => 1000,
    onFrame: (l) => {
      onFrame = l;
      return () => void (onFrame = null);
    },
    onState: (l) => {
      onState = l;
      return () => void (onState = null);
    },
    onError: (l) => {
      onError = l;
      return () => void (onError = null);
    },
    onWarning: (l) => {
      onWarning = l;
      return () => void (onWarning = null);
    },
  };
  return {
    api,
    calls,
    frame: (b: Uint8Array, ms: number) => onFrame?.(b, ms),
    state: (s: CaptureState) => onState?.(s),
    error: (m: string) => onError?.(m),
    warn: (m: string) => onWarning?.(m),
    setSupported: (v: boolean) => void (supported = v),
    hold: () => void (hold = true),
    release: () => release?.(),
    listening: () => onFrame !== null,
  };
}

let h: ReturnType<typeof handlers>;
function handlers() {
  const frames: [number, number][] = [];
  const states: CaptureState[] = [];
  const errors: string[] = [];
  const warnings: string[] = [];
  const hs: CaptureHandlers = {
    onFrame: (b, hostMs) => frames.push([b.byteLength, hostMs]),
    onState: (s) => states.push(s),
    onError: (m) => errors.push(m),
    onWarning: (m) => warnings.push(m),
  };
  return { hs, frames, states, errors, warnings };
}

beforeEach(() => {
  h = handlers();
});

describe("SystemCapture", () => {
  test("refuses to start where the OS or this build cannot capture", async () => {
    const f = fakeApi();
    f.setSupported(false);
    const c = new SystemCapture({ api: f.api, hostNowMs: () => 50_000 });
    await expect(c.start(h.hs)).rejects.toThrow(/not supported/i);
    expect(f.calls).toEqual([]);
  });

  test("frames arrive on the host clock, anchored once at start", async () => {
    const f = fakeApi();
    const c = new SystemCapture({ api: f.api, hostNowMs: () => 50_000 });
    expect(await c.start(h.hs)).toBe(true);
    // native clock read 1000 when host clock read 50000: offset 49000
    f.frame(new Uint8Array(3840), 1020);
    f.frame(new Uint8Array(3840), 1040);
    expect(h.frames).toEqual([[3840, 50_020], [3840, 50_040]]);
    expect(c.active).toBe(true);
  });

  test("state, warning and error events reach the handlers", async () => {
    const f = fakeApi();
    const c = new SystemCapture({ api: f.api, hostNowMs: () => 0 });
    await c.start(h.hs);
    f.state("needs-permission");
    f.state("capturing");
    f.warn("App X does not allow capture");
    expect(h.states).toEqual(["needs-permission", "capturing"]);
    expect(h.warnings).toEqual(["App X does not allow capture"]);
  });

  test("a terminal error stops the capture and is reported once", async () => {
    const f = fakeApi();
    const c = new SystemCapture({ api: f.api, hostNowMs: () => 0 });
    await c.start(h.hs);
    f.error("projection revoked");
    await Promise.resolve();
    expect(h.errors).toEqual(["projection revoked"]);
    expect(f.calls).toContain("stop");
    expect(c.active).toBe(false);
    expect(f.listening()).toBe(false);
  });

  test("stop ends capture and drops listeners; frames after stop are ignored", async () => {
    const f = fakeApi();
    const c = new SystemCapture({ api: f.api, hostNowMs: () => 0 });
    await c.start(h.hs);
    await c.stop();
    f.frame(new Uint8Array(10), 5);
    expect(h.frames).toEqual([]);
    expect(f.calls.at(-1)).toBe("stop");
    expect(f.listening()).toBe(false);
    await c.stop(); // safe twice
  });

  test("stop while the system consent prompt is open cancels the start", async () => {
    const f = fakeApi();
    f.hold();
    const c = new SystemCapture({ api: f.api, hostNowMs: () => 0 });
    const p = c.start(h.hs);
    await Promise.resolve();
    const s = c.stop();
    f.release();
    expect(await p).toBe(false);
    await s;
    expect(f.calls).toContain("stop");
    expect(c.active).toBe(false);
  });

  test("a start that is denied (native rejects) surfaces the error and leaves nothing running", async () => {
    const f = fakeApi();
    f.api.start = async () => {
      throw new Error("User denied screen capture");
    };
    const c = new SystemCapture({ api: f.api, hostNowMs: () => 0 });
    await expect(c.start(h.hs)).rejects.toThrow("User denied");
    expect(c.active).toBe(false);
    expect(f.listening()).toBe(false);
  });
});
