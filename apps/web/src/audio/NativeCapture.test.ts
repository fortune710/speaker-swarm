import { describe, expect, test } from "bun:test";
import { NativeCapture, getTauri, type NativeCaptureHandlers, type TauriGlobal } from "./NativeCapture";

function fakeTauri(
  opts: { rustClock?: number; failStart?: string; supported?: boolean; clockGate?: Promise<void>; startGate?: Promise<void> } = {},
) {
  const calls: { cmd: string; args?: Record<string, unknown> }[] = [];
  const listeners = new Map<string, (e: { payload: unknown }) => void>();
  const unlistened: string[] = [];
  let channel: { onmessage: (d: unknown) => void } | null = null;
  const t: TauriGlobal = {
    core: {
      invoke: async (cmd, args) => {
        calls.push({ cmd, args });
        if (cmd === "capture_clock") {
          await opts.clockGate;
          return opts.rustClock ?? 1000;
        }
        if (cmd === "capture_supported") return opts.supported ?? true;
        if (cmd === "capture_list_sources") return [{ id: "system", name: "System audio", isDefault: true }];
        if (cmd === "capture_start") await opts.startGate;
        if (cmd === "capture_start" && opts.failStart) throw opts.failStart;
        if (cmd === "capture_start") channel = args!.onFrame as typeof channel;
        return undefined;
      },
      // `new` on a function that returns an object yields that object.
      Channel: function () {
        channel = { onmessage: () => {} };
        return channel;
      } as never,
    },
    event: {
      listen: async (name, cb) => {
        listeners.set(name, cb);
        return () => {
          unlistened.push(name);
          listeners.delete(name);
        };
      },
    },
  };
  return { t, calls, listeners, unlistened, channel: () => channel };
}

function handlers() {
  const got = { frames: [] as Uint8Array[], levels: [] as unknown[], states: [] as string[], prompts: [] as unknown[], warnings: [] as string[], errors: [] as string[] };
  const h: NativeCaptureHandlers = {
    onFrame: (b) => got.frames.push(b),
    onLevel: (l) => got.levels.push(l),
    onState: (s) => got.states.push(s),
    onPrompt: (p) => got.prompts.push(p),
    onWarning: (m) => got.warnings.push(m),
    onError: (m) => got.errors.push(m),
  };
  return { h, got };
}

describe("getTauri", () => {
  test("detects the injected global only when complete", () => {
    expect(getTauri({})).toBeNull();
    expect(getTauri({ __TAURI__: {} })).toBeNull();
    expect(getTauri({ __TAURI__: { core: { invoke() {} } } })).toBeNull();
    expect(getTauri({ __TAURI__: fakeTauri().t })).not.toBeNull();
  });
});

describe("NativeCapture", () => {
  test("maps the capture clock to the room clock with the round-trip midpoint", async () => {
    const f = fakeTauri({ rustClock: 1000 });
    let perf = 50;
    const cap = new NativeCapture(f.t, () => 90_000 + perf, () => (perf += 10)); // perf 60 then 70 → mid 65? see below
    const { h } = handlers();
    await cap.start(h);
    const start = f.calls.find((c) => c.cmd === "capture_start")!;
    // hostNow sampled at the midpoint of the clock round trip: perf 60→70, mid 65 ⇒ host 90_065; offset = host − rust.
    expect(start.args!.offsetMs as number).toBeCloseTo(90_065 - 1000, 0);
    expect(start.args!.device ?? null).toBeNull();
  });

  test("forwards binary frames from the channel as Uint8Array, ignoring junk payloads", async () => {
    const f = fakeTauri();
    const cap = new NativeCapture(f.t, () => 0);
    const { h, got } = handlers();
    await cap.start(h);
    const ch = f.channel()!;
    ch.onmessage(new Uint8Array([1, 2, 3]).buffer);
    ch.onmessage([4, 5, 6]); // Tauri may deliver raw bodies as number arrays
    ch.onmessage("nonsense");
    ch.onmessage(null);
    expect(got.frames.map((b) => Array.from(b))).toEqual([[1, 2, 3], [4, 5, 6]]);
  });

  test("relays level, state and prompt events and unsubscribes on stop", async () => {
    const f = fakeTauri();
    const cap = new NativeCapture(f.t, () => 0);
    const { h, got } = handlers();
    await cap.start(h);
    f.listeners.get("capture://level")!({ payload: { rmsDb: -20, peakDb: -6, clipping: false } });
    f.listeners.get("capture://state")!({ payload: "capturing" });
    f.listeners.get("capture://prompt")!({ payload: { title: "Allow", body: "b", actionLabel: "Open", deepLink: "x://y" } });
    f.listeners.get("capture://prompt")!({ payload: null });
    expect(got.levels).toEqual([{ rmsDb: -20, peakDb: -6, clipping: false }]);
    expect(got.states).toEqual(["capturing"]);
    expect(got.prompts.length).toBe(2);
    expect(got.prompts[1]).toBeNull();
    f.listeners.get("capture://warning")!({ payload: "can't exclude own audio" });
    f.listeners.get("capture://warning")!({ payload: 42 }); // malformed: ignored
    expect(got.warnings).toEqual(["can't exclude own audio"]);
    expect(cap.active).toBe(true);
    await cap.stop();
    expect(f.unlistened.sort()).toEqual(["capture://error", "capture://level", "capture://prompt", "capture://state", "capture://warning"]);
    expect(f.calls.at(-1)!.cmd).toBe("capture_stop");
    expect(cap.active).toBe(false);
  });

  test("malformed event payloads are ignored", async () => {
    const f = fakeTauri();
    const cap = new NativeCapture(f.t, () => 0);
    const { h, got } = handlers();
    await cap.start(h);
    f.listeners.get("capture://level")!({ payload: "bad" });
    f.listeners.get("capture://state")!({ payload: 42 });
    f.listeners.get("capture://state")!({ payload: "weird-state" });
    expect(got.levels.length + got.states.length).toBe(0);
  });

  test("a failing start cleans up its listeners and rethrows a message", async () => {
    const f = fakeTauri({ failStart: "backend exploded" });
    const cap = new NativeCapture(f.t, () => 0);
    const { h } = handlers();
    await expect(cap.start(h)).rejects.toThrow("backend exploded");
    expect(f.listeners.size).toBe(0);
    expect(cap.active).toBe(false);
  });

  test("start while active restarts cleanly (old listeners released first)", async () => {
    const f = fakeTauri();
    const cap = new NativeCapture(f.t, () => 0);
    await cap.start(handlers().h);
    await cap.start(handlers().h);
    expect(f.unlistened.length).toBe(5); // level, state, prompt, warning, error
    expect(f.listeners.size).toBe(5);
  });

  test("stop is idempotent and safe when never started", async () => {
    const f = fakeTauri();
    const cap = new NativeCapture(f.t, () => 0);
    await cap.stop();
    await cap.start(handlers().h);
    await cap.stop();
    await cap.stop();
    expect(f.calls.filter((c) => c.cmd === "capture_stop").length).toBe(1);
  });

  test("lists sources, selects a source, reports support", async () => {
    const f = fakeTauri({ supported: false });
    const cap = new NativeCapture(f.t, () => 0);
    expect(await cap.supported()).toBe(false);
    expect((await cap.listSources())[0]!.id).toBe("system");
    await cap.start(handlers().h);
    await cap.selectSource("hdmi.monitor");
    expect(f.calls.at(-1)).toEqual({ cmd: "capture_select_source", args: { id: "hdmi.monitor" } });
    await cap.selectSource(null);
    expect(f.calls.at(-1)).toEqual({ cmd: "capture_select_source", args: { id: null } });
  });

  test("stop() while the clock round trip is pending cancels the start: no listeners, no capture_start", async () => {
    let open!: () => void;
    const f = fakeTauri({ clockGate: new Promise<void>((r) => (open = r)) });
    const cap = new NativeCapture(f.t, () => 0);
    const { h } = handlers();
    const started = cap.start(h);
    await Promise.resolve();
    await cap.stop();
    open();
    await started;
    expect(f.calls.some((c) => c.cmd === "capture_start")).toBe(false);
    expect(f.listeners.size).toBe(0);
    expect(cap.active).toBe(false);
  });

  test("stop() while capture_start is in flight stops the capture that then began", async () => {
    let open!: () => void;
    const f = fakeTauri({ startGate: new Promise<void>((r) => (open = r)) });
    const cap = new NativeCapture(f.t, () => 0);
    const { h } = handlers();
    const started = cap.start(h);
    for (let i = 0; i < 20; i++) await Promise.resolve();
    expect(f.calls.some((c) => c.cmd === "capture_start")).toBe(true);
    await cap.stop();
    open();
    await started;
    expect(f.calls.filter((c) => c.cmd === "capture_stop")).toHaveLength(1);
    expect(f.listeners.size).toBe(0);
    expect(cap.active).toBe(false);
  });

  test("a terminal capture error from the backend reaches the host, and retry() re-asks the backend", async () => {
    const f = fakeTauri();
    const cap = new NativeCapture(f.t, () => 0);
    const { h, got } = handlers();
    await cap.start(h);
    f.listeners.get("capture://error")!({ payload: "could not start parec (install pulseaudio-utils)" });
    f.listeners.get("capture://error")!({ payload: 42 }); // junk ignored
    expect(got.errors).toEqual(["could not start parec (install pulseaudio-utils)"]);
    await cap.retry();
    expect(f.calls.at(-1)!.cmd).toBe("capture_retry");
  });

  test("stop() on a settled, stopped capture stays a no-op", async () => {
    const f = fakeTauri();
    const cap = new NativeCapture(f.t, () => 0);
    await cap.start(handlers().h);
    await cap.stop();
    await cap.stop();
    expect(f.calls.filter((c) => c.cmd === "capture_stop")).toHaveLength(1);
  });

  test("overlapping starts leave exactly one listener set, and the older start reports cancelled", async () => {
    const f = fakeTauri();
    const cap = new NativeCapture(f.t, () => 0);
    const a = cap.start(handlers().h);
    const b = cap.start(handlers().h);
    expect(await a).toBe(false);
    expect(await b).toBe(true);
    expect(f.listeners.size).toBe(5);
    await cap.stop();
    expect(f.listeners.size).toBe(0);
    expect(f.calls.filter((c) => c.cmd === "capture_start")).toHaveLength(1);
  });
});
