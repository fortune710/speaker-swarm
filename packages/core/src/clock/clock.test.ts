import { describe, expect, test } from "bun:test";
import { computeNtp } from "./ntp";
import { ClockEstimator } from "./estimator";
import { ClockService } from "./ClockService";
import { hostMsToContextTime } from "./audioClockMap";

describe("ntp math", () => {
  test("symmetric delay yields correct offset", () => {
    // local=1000, server=2000 → offset +1000
    const r = computeNtp({ t0: 1000, t1: 2100, t2: 2100, t3: 1200 });
    expect(r.offsetMs).toBeCloseTo(1000, 5);
    expect(r.rttMs).toBeCloseTo(200, 5);
  });

  test("asymmetric delay still bounded", () => {
    const r = computeNtp({ t0: 0, t1: 50, t2: 60, t3: 200 });
    expect(r.rttMs).toBe(190);
    expect(Number.isFinite(r.offsetMs)).toBe(true);
  });
});

describe("estimator", () => {
  test("rejects high-RTT outliers and converges", () => {
    const est = new ClockEstimator({ windowSize: 16 });
    for (let i = 0; i < 20; i++) {
      const t0 = i * 100;
      const good = i !== 5;
      const rtt = good ? 10 : 200;
      est.push({
        t0,
        t1: t0 + 1000 + rtt / 2,
        t2: t0 + 1000 + rtt / 2,
        t3: t0 + rtt,
      });
    }
    expect(Math.abs(est.getOffsetMs() - 1000)).toBeLessThan(5);
  });

  test("estimates drift under ppm bias", () => {
    const est = new ClockEstimator({ windowSize: 32 });
    const driftPpm = 100; // 100 ppm
    for (let i = 0; i < 30; i++) {
      const t0 = i * 1000;
      const offset = 500 + (t0 * driftPpm) / 1e6;
      est.push({
        t0,
        t1: t0 + offset + 5,
        t2: t0 + offset + 5,
        t3: t0 + 10,
      });
    }
    expect(Math.abs(est.getDriftPpm() - driftPpm)).toBeLessThan(40);
  });
});

describe("ClockService", () => {
  test("recovers after burst of samples (<5s reconnect path)", () => {
    const pongs: Array<(s: { t0: number; t1: number; t2: number }) => void> = [];
    let now = 0;
    const svc = new ClockService({
      transport: {
        sendPing: (t0) => {
          pongs[0]?.({ t0, t1: t0 + 1000 + 5, t2: t0 + 1000 + 5 });
        },
        onPong: (h) => {
          pongs[0] = h;
        },
      },
      clock: { now: () => now },
      burstIntervalMs: 1,
      burstDurationMs: 10,
      steadyIntervalMs: 1000,
    });
    svc.start();
    for (let i = 0; i < 20; i++) {
      now += 50;
      svc.ingestSample({
        t0: now,
        t1: now + 1000 + 4,
        t2: now + 1000 + 4,
        t3: now + 8,
      });
    }
    expect(Math.abs(svc.quality().offsetMs - 1000)).toBeLessThan(5);
    // simulate reconnect recovery
    svc.burst();
    now += 100;
    for (let i = 0; i < 10; i++) {
      now += 50;
      svc.ingestSample({
        t0: now,
        t1: now + 1000 + 3,
        t2: now + 1000 + 3,
        t3: now + 6,
      });
    }
    expect(Math.abs(svc.quality().offsetMs - 1000)).toBeLessThan(5);
    svc.stop();
  });
});

describe("audioClockMap", () => {
  test("round-trips host time", () => {
    const reading = {
      contextTime: 10,
      performanceTime: 5000,
      outputLatencySec: 0.01,
      baseLatencySec: 0.005,
    };
    const state = { hostOffsetMs: 1000 };
    const ctx = hostMsToContextTime(7000, reading, state);
    expect(ctx).toBeCloseTo(10 + (7000 - 1000 - 5000) / 1000 - 0.015, 6);
  });
});
