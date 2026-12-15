/// <reference types="bun" />
import { describe, expect, test } from "bun:test";

import { DriftLoop } from "./DriftLoop";
import { FakeBackend } from "./FakeBackend";
import { PlayerPort } from "./PlayerPort";

/** Timeline: the media should be at (now - 1000) ms; i.e. expected(now) = now - 1000. */
async function setup(opts: { latencyMs?: number | null; offsetFromExpectedMs?: number } = {}) {
  const backend = new FakeBackend();
  backend.latencyMs = opts.latencyMs === undefined ? 0 : opts.latencyMs;
  backend.durationMs = 10_000_000;
  const port = new PlayerPort(backend);
  await port.load("u");
  port.play();
  let now = 100_000;
  const samples: Array<{ errorMs: number; rate: number; action: string }> = [];
  const warnings: string[] = [];
  const loop = new DriftLoop({
    player: port,
    now: () => now,
    expectedPositionMs: (t) => t - 1000,
    onSample: (s) => samples.push(s),
    warn: (m) => warnings.push(m),
  });
  const expectedNow = () => now + (opts.latencyMs ?? 0) - 1000;
  /** Put the player `errMs` ahead of where it should be. */
  const setError = (errMs: number) => {
    backend.positionMs = expectedNow() + errMs;
    backend.emit();
  };
  return {
    backend,
    port,
    loop,
    samples,
    warnings,
    setError,
    advance: (ms: number) => {
      now += ms;
    },
    getNow: () => now,
  };
}

const flush = () => new Promise<void>((r) => setTimeout(r, 0));

describe("DriftLoop: correction", () => {
  test("inside the deadband: rate stays 1 and nothing is seeked", async () => {
    const t = await setup();
    t.setError(0.5);
    const r = t.loop.tick();
    expect(r.action).toBe("hold");
    expect(t.backend.callsOf("seekToMs")).toHaveLength(0);
    expect(t.backend.rate).toBe(1);
  });

  test("player ahead by 5 ms: slows down within [0.999, 1.001], never seeks", async () => {
    const t = await setup();
    t.setError(5);
    const r = t.loop.tick();
    expect(r.action).toBe("slew");
    expect(t.backend.rate).toBeLessThan(1);
    expect(t.backend.rate).toBeGreaterThanOrEqual(0.999);
    expect(t.backend.callsOf("seekToMs")).toHaveLength(0);
  });

  test("player behind by 5 ms: speeds up within the clamp", async () => {
    const t = await setup();
    t.setError(-5);
    t.loop.tick();
    expect(t.backend.rate).toBeGreaterThan(1);
    expect(t.backend.rate).toBeLessThanOrEqual(1.001);
  });

  test("error of 40 ms or more: one hard seek to the expected position, rate reset to 1", async () => {
    const t = await setup();
    t.setError(60);
    const r = t.loop.tick();
    expect(r.action).toBe("resync");
    const seeks = t.backend.callsOf("seekToMs");
    expect(seeks).toHaveLength(1);
    expect(seeks[0]?.args[0]).toBe(99_000); // expected(100_000)
    expect(t.backend.rate).toBe(1);
  });

  test("a large error keeps resyncing only once per minimum gap (no seek storm)", async () => {
    const t = await setup();
    t.setError(200);
    t.loop.tick();
    await flush();
    t.advance(600); // beyond settle window, inside the 1 s hard-seek gap
    t.setError(200);
    expect(t.loop.tick().action).toBe("skip");
    expect(t.backend.callsOf("seekToMs")).toHaveLength(1);
    t.advance(1000);
    t.setError(200);
    expect(t.loop.tick().action).toBe("resync");
    expect(t.backend.callsOf("seekToMs")).toHaveLength(2);
  });

  test("reports each sample's error and rate", async () => {
    const t = await setup();
    t.setError(5);
    t.loop.tick();
    expect(t.samples).toHaveLength(1);
    expect(t.samples[0]?.errorMs).toBeCloseTo(5, 6);
    expect(t.samples[0]?.action).toBe("slew");
  });
});

describe("DriftLoop: when not to correct", () => {
  test("skips while buffering", async () => {
    const t = await setup();
    t.setError(5);
    t.backend.emit({ isBuffering: true });
    expect(t.loop.tick().action).toBe("skip");
    expect(t.backend.rate).toBe(1);
  });

  test("skips while not loaded", async () => {
    const t = await setup();
    t.backend.emit({ isLoaded: false });
    expect(t.loop.tick().action).toBe("skip");
  });

  test("skips when the player is not meant to be playing", async () => {
    const t = await setup();
    t.port.pause();
    t.setError(100);
    expect(t.loop.tick().action).toBe("skip");
    expect(t.backend.callsOf("seekToMs")).toHaveLength(0);
  });

  test("skips when the OS paused it (interruption handling owns that)", async () => {
    const t = await setup();
    t.backend.emit({ playing: false });
    expect(t.loop.tick().action).toBe("skip");
  });

  test("ignores samples during the settle window after a seek", async () => {
    const t = await setup();
    t.setError(100);
    t.loop.tick();
    await flush();
    t.advance(200); // inside 500 ms settle window
    t.setError(100);
    expect(t.loop.tick().action).toBe("skip");
  });

  test("resumes correcting after the settle window", async () => {
    const t = await setup();
    t.setError(100);
    t.loop.tick();
    await flush();
    t.advance(600);
    t.setError(5);
    expect(t.loop.tick().action).toBe("slew");
  });

  test("does nothing after the track finished", async () => {
    const t = await setup();
    t.backend.emit({ didJustFinish: true });
    expect(t.loop.tick().action).toBe("skip");
  });

  test("skips after dispose of the player", async () => {
    const t = await setup();
    t.port.dispose();
    expect(t.loop.tick().action).toBe("skip");
  });
});

describe("DriftLoop: output latency", () => {
  test("expects the position the listener will hear: now + latency", async () => {
    const t = await setup({ latencyMs: 30 });
    t.setError(0); // exactly at expected(now + 30)
    expect(t.loop.tick().action).toBe("hold");
    t.setError(5);
    expect(t.loop.tick().action).toBe("slew");
  });

  test("hard resync targets the latency-adjusted position", async () => {
    const t = await setup({ latencyMs: 30 });
    t.setError(100);
    t.loop.tick();
    expect(t.backend.callsOf("seekToMs")[0]?.args[0]).toBe(99_030);
  });

  test("null latency is treated as 0 and warned about once", async () => {
    const t = await setup({ latencyMs: null });
    t.setError(0);
    t.loop.tick();
    t.loop.tick();
    expect(t.warnings).toHaveLength(1);
    expect(t.samples.at(-1)?.errorMs).toBeCloseTo(0, 6);
  });
});

describe("DriftLoop: robustness", () => {
  test("a clock jump causes one hard resync, then settles (no oscillation)", async () => {
    const t = await setup();
    t.setError(0);
    t.loop.tick();
    // expected timeline jumps 80 ms (clock re-estimate): player is now 80 ms behind
    t.setError(-80);
    expect(t.loop.tick().action).toBe("resync");
    await flush();
    t.advance(600);
    t.setError(0);
    expect(t.loop.tick().action).toBe("hold");
    expect(t.backend.callsOf("seekToMs")).toHaveLength(1);
  });

  test("a failing seek does not wedge the loop", async () => {
    const t = await setup();
    t.setError(100);
    t.backend.failNext = { method: "seekToMs", error: new Error("seek failed") };
    t.loop.tick();
    await flush();
    t.advance(2000);
    t.setError(100);
    expect(t.loop.tick().action).toBe("resync");
  });

  test("non-finite expected position is skipped", async () => {
    const t = await setup();
    const backend = new FakeBackend();
    const port = new PlayerPort(backend);
    await port.load("u");
    port.play();
    const loop = new DriftLoop({
      player: port,
      now: () => 1,
      expectedPositionMs: () => Number.NaN,
    });
    expect(loop.tick().action).toBe("skip");
    expect(t).toBeDefined();
  });
});

describe("DriftLoop: scheduling", () => {
  test("start ticks on the interval, stop cancels, start twice does not double up", async () => {
    const t = await setup();
    const timers: Array<{ fn: () => void; ms: number; cancelled: boolean }> = [];
    const loop = new DriftLoop({
      player: t.port,
      now: t.getNow,
      expectedPositionMs: (n) => n - 1000,
      onSample: () => {},
      schedule: (fn, ms) => {
        const timer = { fn, ms, cancelled: false };
        timers.push(timer);
        return () => {
          timer.cancelled = true;
        };
      },
    });
    loop.start();
    loop.start();
    expect(timers).toHaveLength(1);
    expect(timers[0]?.ms).toBe(250);
    loop.stop();
    expect(timers[0]?.cancelled).toBe(true);
    loop.stop(); // safe
  });
});

describe("DriftLoop.markSeek", () => {
  test("a seek made elsewhere opens the settle window", async () => {
    const t = await setup();
    t.setError(100);
    t.loop.markSeek();
    expect(t.loop.tick().action).toBe("skip");
    t.advance(600);
    t.setError(5);
    expect(t.loop.tick().action).toBe("slew");
  });
});
