import { describe, expect, test } from "bun:test";
import {
  FRAME_HEADER_BYTES,
  FramePacketError,
  JitterEstimator,
  LiveJitterBuffer,
  PcmDecoder,
  decodeFramePacket,
  encodeFramePacket,
  encodePcmPayload,
  type BufferEvent,
  type JitterBufferOptions,
} from "./index";
import {
  CH,
  FRAME_MS,
  N,
  expectedAt,
  makePacket,
  makeStream,
  maxStep,
  mulberry32,
  runNode,
  simulateNetwork,
  type NetOpts,
  type PullLog,
} from "./testing";

const T0 = 10_000;
const D = 250;

function mk(o: JitterBufferOptions = {}) {
  const events: BufferEvent[] = [];
  const buf = new LiveJitterBuffer({ onEvent: (e) => events.push(e), ...o });
  return { buf, events };
}

function playNode(
  frames: number,
  net: NetOpts,
  o: JitterBufferOptions = {},
  run: { ppm?: number; suspend?: [number, number]; seed?: number } = {},
  per?: Parameters<typeof makeStream>[2],
) {
  const { buf, events } = mk(o);
  const arrivals = simulateNetwork(makeStream(frames, T0, per), net, mulberry32(run.seed ?? 7));
  const log = runNode(buf, arrivals, {
    startMs: T0,
    // Stop before the finite test stream runs dry: end-of-stream is not an outage.
    endMs: T0 + (frames - 2) * FRAME_MS + (o.playoutDelayMs ?? D),
    ppm: run.ppm,
    suspend: run.suspend,
  });
  return { buf, events, log, arrivals };
}

const after = (log: PullLog[], t: number) => log.filter((l) => l.t >= t);
const kinds = (log: PullLog[]) => new Set(log.map((l) => l.res.kind));
const aligned = (log: PullLog[], d = D, tol = 1.5) =>
  log.filter((l) => l.res.kind === "audio").every((l) => Math.abs(l.res.positionMs - (l.t - d)) <= tol);

// ───────────────────────── wire format ─────────────────────────
describe("FramePacket", () => {
  test("round-trips fields and payload", () => {
    const p = { seq: 123456, captureHostMs: 1234567.25, sampleIndex: 9_600_000, silence: false, payload: new Uint8Array([1, 2, 3, 250]) };
    const b = encodeFramePacket(p);
    expect(b.length).toBe(FRAME_HEADER_BYTES + 4);
    expect(decodeFramePacket(b)).toEqual(p);
  });
  test("silence marker carries no payload", () => {
    const p = { seq: 1, captureHostMs: 5, sampleIndex: 0, silence: true, payload: new Uint8Array(0) };
    const out = decodeFramePacket(encodeFramePacket(p));
    expect(out.silence).toBe(true);
    expect(out.payload.length).toBe(0);
  });
  test("u32 seq boundaries survive", () => {
    for (const seq of [0, 1, 0x7fffffff, 0x80000000, 0xffffffff]) {
      const p = { seq, captureHostMs: 1, sampleIndex: 0, silence: true, payload: new Uint8Array(0) };
      expect(decodeFramePacket(encodeFramePacket(p)).seq).toBe(seq);
    }
  });
  test("rejects truncated, bad magic, bad version, and length mismatch (never throws non-FramePacketError)", () => {
    const good = encodeFramePacket({ seq: 1, captureHostMs: 1, sampleIndex: 0, silence: false, payload: new Uint8Array(8) });
    expect(() => decodeFramePacket(good.slice(0, 10))).toThrow(FramePacketError);
    expect(() => decodeFramePacket(good.slice(0, good.length - 1))).toThrow(FramePacketError);
    const badMagic = good.slice();
    badMagic[0] = 0;
    expect(() => decodeFramePacket(badMagic)).toThrow(FramePacketError);
    const badVer = good.slice();
    badVer[2] = 99;
    expect(() => decodeFramePacket(badVer)).toThrow(FramePacketError);
    const extra = new Uint8Array(good.length + 3);
    extra.set(good);
    expect(() => decodeFramePacket(extra)).toThrow(FramePacketError);
    expect(() => decodeFramePacket(new Uint8Array(0))).toThrow(FramePacketError);
  });
});

describe("PcmDecoder", () => {
  const frame = new Float32Array(N * CH).fill(0.5);
  test("decode inverts encodePcmPayload", () => {
    const d = new PcmDecoder(N * CH);
    expect(Array.from(d.decode(encodePcmPayload(frame)).slice(0, 4))).toEqual([0.5, 0.5, 0.5, 0.5]);
  });
  test("conceal repeats last frame at half amplitude each time, zeros with no history", () => {
    const d = new PcmDecoder(N * CH);
    expect(d.conceal().every((v) => v === 0)).toBe(true);
    d.decode(encodePcmPayload(frame));
    expect(d.conceal()[0]).toBeCloseTo(0.25, 6);
    expect(d.conceal()[0]).toBeCloseTo(0.125, 6);
  });
  test("reset clears history; wrong-sized payload is rejected", () => {
    const d = new PcmDecoder(N * CH);
    d.decode(encodePcmPayload(frame));
    d.reset();
    expect(d.conceal().every((v) => v === 0)).toBe(true);
    expect(() => d.decode(new Uint8Array(7))).toThrow();
  });
});

// ───────────────────── jitter estimator ─────────────────────
describe("JitterEstimator", () => {
  test("constant transit has zero jitter; alternating 40/60 converges near 20", () => {
    const a = new JitterEstimator();
    for (let i = 0; i < 100; i++) a.observe(40, i * 20);
    expect(a.jitterMs()).toBeCloseTo(0, 6);
    const b = new JitterEstimator();
    for (let i = 0; i < 400; i++) b.observe(i % 2 ? 60 : 40, i * 20);
    expect(b.jitterMs()).toBeGreaterThan(17);
    expect(b.jitterMs()).toBeLessThan(21);
  });
  test("recommendation = p99 transit + margin, clamped to [150, 500]", () => {
    const e = new JitterEstimator();
    for (let i = 0; i < 300; i++) e.observe(40, i * 20);
    expect(e.recommendedDelayMs(6000)).toBe(150);
    const f = new JitterEstimator();
    for (let i = 0; i < 300; i++) f.observe(300, i * 20);
    expect(f.recommendedDelayMs(6000)).toBeCloseTo(340, -1);
    const g = new JitterEstimator();
    for (let i = 0; i < 300; i++) g.observe(2000, i * 20);
    expect(g.recommendedDelayMs(6000)).toBe(500);
  });
  test("rises immediately on a spike, shrinks only after calm, monotonically, without oscillating", () => {
    const e = new JitterEstimator();
    let t = 0;
    const obs = (tr: number) => {
      e.observe(tr, t);
      t += 20;
    };
    for (let i = 0; i < 200; i++) obs(40);
    for (let i = 0; i < 30; i++) obs(220);
    expect(e.recommendedDelayMs(t)).toBeGreaterThanOrEqual(240);
    const peak = e.recommendedDelayMs(t);
    for (let i = 0; i < 250; i++) obs(40); // +5 s calm
    expect(e.recommendedDelayMs(t)).toBeGreaterThanOrEqual(peak - 1);
    let prev = e.recommendedDelayMs(t);
    for (let i = 0; i < 3000; i++) {
      obs(40);
      const r = e.recommendedDelayMs(t);
      expect(r).toBeLessThanOrEqual(prev + 1e-9); // never oscillates upward
      prev = r;
    }
    expect(prev).toBe(150);
  });
});

// ───────────────────── happy path ─────────────────────
describe("LiveJitterBuffer: happy path", () => {
  test("idle before any packet: silence of exactly one frame", () => {
    const { buf } = mk();
    const r = buf.pull(T0);
    expect(r.state).toBe("idle");
    expect(r.kind).toBe("silence");
    expect(r.samples.length).toBe(N * CH);
    expect(r.samples.every((v) => v === 0)).toBe(true);
  });

  test("steady stream: starts at capture+D, then plays the exact tone on the shared timeline", () => {
    const { buf, events, log } = playNode(500, { baseMs: 40 });
    const firstAudio = log.find((l) => l.res.kind === "audio")!;
    expect(firstAudio.t).toBeGreaterThanOrEqual(T0 + D - 1);
    expect(firstAudio.t).toBeLessThanOrEqual(T0 + D + FRAME_MS);
    expect(events.some((e) => e.type === "started")).toBe(true);
    const settled = after(log, T0 + 600).filter((l) => l.t < T0 + 9000);
    expect(kinds(settled)).toEqual(new Set(["audio"]));
    expect(aligned(settled)).toBe(true);
    for (const l of settled) {
      for (const i of [0, 100, 959]) {
        expect(l.res.samples[i * CH]!).toBeCloseTo(expectedAt(l.res.positionMs, T0, i), 2);
      }
    }
    expect(buf.stats().concealed).toBe(0);
  });

  test("reordered packets (±30 ms jitter, base 40) play in order with no loss", () => {
    const { buf, log } = playNode(500, { baseMs: 40, jitterMs: 30 });
    expect(buf.stats().concealed).toBe(0);
    expect(kinds(after(log, T0 + 600).filter((l) => l.t < T0 + 9000))).toEqual(new Set(["audio"]));
  });

  test("duplicates are counted and ignored", () => {
    const { buf } = playNode(300, { baseMs: 40, dupRate: 0.3 });
    expect(buf.stats().duplicates).toBeGreaterThan(30);
    expect(buf.stats().concealed).toBe(0);
  });

  test("a packet that missed its playout window is reported stale and never played", () => {
    const { buf } = mk();
    expect(buf.push(makePacket(0, T0), T0 + 5)).toBe("queued");
    expect(buf.push(makePacket(1, T0), T0 + 30 + 20 + D + 100)).toBe("stale");
    expect(buf.stats().stale).toBe(1);
  });

  test("a timestamp far in the future is rejected as invalid", () => {
    const { buf } = mk();
    expect(buf.push(makePacket(0, T0 + 5000), T0)).toBe("invalid");
    expect(buf.stats().invalid).toBe(1);
  });

  test("u32 sequence wraparound keeps playing in order", () => {
    const { buf, log } = playNode(300, { baseMs: 40 }, {}, {}, () => ({ seqBase: 0xffffffe0 }));
    expect(buf.stats().concealed).toBe(0);
    expect(kinds(after(log, T0 + 600).filter((l) => l.t < T0 + 5000))).toEqual(new Set(["audio"]));
  });

  test("playout delay defaults to 250 ms and clamps to 150–500 ms", () => {
    expect(mk().buf.playoutDelayMs).toBe(250);
    expect(mk({ playoutDelayMs: 20 }).buf.playoutDelayMs).toBe(150);
    expect(mk({ playoutDelayMs: 9000 }).buf.playoutDelayMs).toBe(500);
    const { buf } = mk();
    buf.setPlayoutDelay(10, T0);
    expect(buf.playoutDelayMs).toBe(150);
    buf.setPlayoutDelay(10_000, T0);
    expect(buf.playoutDelayMs).toBe(500);
  });

  test("reset returns to idle and clears the queue", () => {
    const { buf } = playNode(100, { baseMs: 40 });
    buf.reset();
    expect(buf.state).toBe("idle");
    expect(buf.stats().queueFrames).toBe(0);
  });
});

// ───────────────────── jitter / loss adaptation ─────────────────────
describe("LiveJitterBuffer: jitter and loss", () => {
  test("±30 ms jitter on a bad link: recommendation rises and, once applied, playback is clean", () => {
    // base 200 ± 30 → transit up to 230 ms; the 150 ms floor cannot cover it.
    const { buf, log } = playNode(
      600,
      { baseMs: 200, jitterMs: 30 },
      { playoutDelayMs: 150 },
      {},
    );
    // Re-run applying the recommendation at 4 s, with a fresh identical network.
    const net = simulateNetwork(makeStream(600, T0), { baseMs: 200, jitterMs: 30 }, mulberry32(7));
    const b2 = new LiveJitterBuffer({ playoutDelayMs: 150 });
    let applied = 0;
    const log2 = runNode(b2, net, {
      startMs: T0,
      endMs: T0 + 12_600,
      onTick: (t, b) => {
        if (!applied && t >= T0 + 4000) {
          applied = b.recommendedDelayMs(t);
          b.setPlayoutDelay(applied, t);
        }
      },
    });
    // 150 ms really was too small: frames arrive after their window and are discarded as stale.
    expect(buf.stats().stale + buf.stats().concealed + buf.stats().rebuffers).toBeGreaterThan(0);
    expect(applied).toBeGreaterThanOrEqual(255);
    expect(applied).toBeLessThanOrEqual(500);
    const late = after(log2, T0 + 6500).filter((l) => l.t < T0 + 11_800); // before the finite stream runs dry
    expect(kinds(late)).toEqual(new Set(["audio"]));
    expect(aligned(late, applied)).toBe(true);
    expect(log.length).toBeGreaterThan(0);
  });

  test("2% random loss is concealed: ~2% of frames, never a rebuffer, only audio/concealed output", () => {
    const { buf, log } = playNode(3000, { baseMs: 40, jitterMs: 10, lossRate: 0.02 }, {}, { seed: 11 });
    const s = buf.stats();
    const frac = s.concealed / s.played;
    expect(frac).toBeGreaterThan(0.01);
    expect(frac).toBeLessThan(0.035);
    expect(s.rebuffers).toBe(0);
    expect(kinds(after(log, T0 + 600).filter((l) => l.t < T0 + 59_000))).toEqual(new Set(["audio", "concealed"]));
  });

  test("concealed frames are decayed repeats, never louder than the last good frame", () => {
    const { log } = playNode(300, { baseMs: 40, dropRanges: [[100, 102]] });
    const c = log.filter((l) => l.res.kind === "concealed");
    // 2 lost frames; the 10 ms phase between pull cadence and frame edges means they touch 2–3 windows.
    expect(c.length).toBeGreaterThanOrEqual(2);
    expect(c.length).toBeLessThanOrEqual(3);
    const peak = (s: Float32Array) => s.reduce((m, v) => Math.max(m, Math.abs(v)), 0);
    for (const l of c) expect(peak(l.res.samples)).toBeLessThanOrEqual(0.5 + 1e-6);
    // At least one window is entirely concealed and so strictly quieter than the real frames.
    expect(Math.min(...c.map((l) => peak(l.res.samples)))).toBeLessThan(0.3);
  });

  test("a gap within the concealment budget (3 frames) never leaves PLAYING", () => {
    const { buf, events, log } = playNode(300, { baseMs: 40, dropRanges: [[100, 103]] });
    expect(buf.stats().concealed).toBe(3);
    expect(buf.stats().rebuffers).toBe(0);
    expect(events.some((e) => e.type === "buffering")).toBe(false);
    expect(log.every((l) => l.res.state !== "rebuffering")).toBe(true);
  });

  test("a 5-frame burst exceeds the budget: fade out, rebuffer, recover on the timeline", () => {
    const { buf, events, log } = playNode(300, { baseMs: 40, dropRanges: [[100, 105]] });
    expect(buf.stats().rebuffers).toBe(1);
    expect(events.filter((e) => e.type === "buffering").length).toBe(1);
    expect(events.filter((e) => e.type === "recovered").length).toBe(1);
    expect(log.filter((l) => l.res.kind === "fadeout").length).toBe(1);
    expect(aligned(after(log, T0 + 3000))).toBe(true);
    expect(kinds(after(log, T0 + 3000).filter((l) => l.t < T0 + 5500))).toEqual(new Set(["audio"]));
  });
});

// ───────────────────── break in transmission ─────────────────────
describe("LiveJitterBuffer: outage and rebuffering", () => {
  for (const [label, frames] of [
    ["200 ms", 10],
    ["2 s", 100],
    ["10 s", 500],
  ] as const) {
    test(`outage of ${label}: fade, hold silence, rejoin in sync, no stale audio, no click`, () => {
      const start = 200;
      const total = start + frames + 300;
      const { buf, events, log } = playNode(total, {
        baseMs: 40,
        dropRanges: [[start, start + frames]],
      });
      expect(buf.stats().rebuffers).toBe(1);
      expect(events.filter((e) => e.type === "buffering").length).toBe(1);
      expect(events.filter((e) => e.type === "recovered").length).toBe(1);

      // The fade-out frame ramps to zero; the next pulls are silent while we wait.
      const fi = log.findIndex((l) => l.res.kind === "fadeout");
      expect(fi).toBeGreaterThan(0);
      const fade = log[fi]!.res.samples;
      expect(Math.abs(fade[(N - 1) * CH]!)).toBeLessThan(1e-3);
      expect(log[fi + 1]!.res.kind).toBe("silence");
      expect(log[fi + 1]!.res.state).toBe("rebuffering");

      // Every audible frame is exactly the frame due *now*: nothing stale is replayed.
      expect(aligned(log)).toBe(true);

      // Recovery happens when the first post-outage frame is due, not when the backlog drains.
      const resumeDue = T0 + (start + frames) * FRAME_MS + D;
      const first = log.find((l) => l.t > resumeDue - 40 && l.res.kind === "audio")!;
      expect(first.t).toBeLessThanOrEqual(resumeDue + 2 * FRAME_MS);
      expect(first.t).toBeGreaterThanOrEqual(resumeDue - FRAME_MS);
      expect(Math.abs(first.res.samples[0]!)).toBeLessThan(0.02); // fade-in starts from zero

      // Fully back to bit-exact tone afterwards.
      const tail = after(log, resumeDue + 300);
      expect(kinds(tail.filter((l) => l.t < T0 + total * FRAME_MS - 200))).toEqual(new Set(["audio"]));
      for (const l of tail.slice(0, 20)) {
        expect(l.res.samples[0]!).toBeCloseTo(expectedAt(l.res.positionMs, T0, 0), 2);
      }
      // No clicks anywhere in the run (tone step ≈0.013; allow 4x).
      expect(maxStep(log)).toBeLessThan(0.055);
    });
  }

  test("outage before playback ever started is not counted as loss", () => {
    const { buf, log } = playNode(200, { baseMs: 40, dropRanges: [[0, 15]] });
    expect(buf.stats().concealed).toBe(0);
    expect(buf.stats().rebuffers).toBe(0);
    const first = log.find((l) => l.res.kind === "audio")!;
    expect(first.t).toBeGreaterThanOrEqual(T0 + 15 * FRAME_MS + D - 1);
    expect(first.t).toBeLessThanOrEqual(T0 + 15 * FRAME_MS + D + 2 * FRAME_MS);
  });

  test("a packet lost right after a silence run is concealed as silence, not as pre-silence audio", () => {
    // frames 10..12 are host silence markers, frame 13 is lost, the rest are loud.
    const { log } = playNode(60, { baseMs: 40, dropRanges: [[13, 14]] }, {}, {}, (k) => ({ silence: k >= 10 && k < 13 }));
    const lost = log.find((l) => l.res.kind === "concealed");
    expect(lost).toBeDefined();
    // the first concealed window straddles silence (frame 12) and the lost frame 13
    expect(lost!.res.positionMs).toBeLessThan(T0 + 14 * FRAME_MS);
    expect(Math.max(...Array.from(lost!.res.samples, Math.abs))).toBe(0);
  });

  test("host-side silence (DTX heartbeat packets) is not an outage", () => {
    const { buf, log } = playNode(400, { baseMs: 40 }, {}, {}, (k) => ({ silence: k >= 100 && k < 250 }));
    expect(buf.stats().concealed).toBe(0);
    expect(buf.stats().rebuffers).toBe(0);
    const quiet = log.filter((l) => l.t >= T0 + 100 * FRAME_MS + D + 40 && l.t < T0 + 250 * FRAME_MS + D - 40);
    expect(quiet.length).toBeGreaterThan(100);
    expect(quiet.every((l) => l.res.samples.every((v) => v === 0))).toBe(true);
    expect(quiet.every((l) => l.res.state === "playing")).toBe(true);
    expect(kinds(after(log, T0 + 250 * FRAME_MS + D + 60).filter((l) => l.t < T0 + 7000))).toEqual(new Set(["audio"]));
  });

  test("late joiner starts mid-stream on the shared timeline", () => {
    const frames = 600;
    const { buf } = mk();
    const arrivals = simulateNetwork(makeStream(frames, T0), { baseMs: 40 }, mulberry32(3)).filter(
      (a) => a.packet.seq >= 250,
    );
    const log = runNode(buf, arrivals, { startMs: T0 + 250 * FRAME_MS + 40, endMs: T0 + frames * FRAME_MS });
    const first = log.find((l) => l.res.kind === "audio")!;
    expect(first.t).toBeLessThanOrEqual(T0 + 250 * FRAME_MS + D + 2 * FRAME_MS);
    expect(aligned(log)).toBe(true);
    const l = log[log.length - 5]!;
    expect(l.res.samples[0]!).toBeCloseTo(expectedAt(l.res.positionMs, T0, 0), 2);
  });

  test("suspended node (backgrounded tab) resyncs instead of replaying its backlog", () => {
    const { buf, events, log } = playNode(
      700,
      { baseMs: 40 },
      {},
      { suspend: [T0 + 5000, T0 + 8000] },
    );
    expect(buf.stats().resyncs + buf.stats().rebuffers).toBeGreaterThan(0);
    expect(events.some((e) => e.type === "resync" || e.type === "buffering")).toBe(true);
    const resumed = after(log, T0 + 8000);
    expect(aligned(resumed)).toBe(true); // never plays a stale frame
    expect(kinds(after(log, T0 + 9500).filter((l) => l.t < T0 + 13_000))).toEqual(new Set(["audio"]));
  });

  test("an expired pre-step packet arriving late does not wipe the queued post-step frames", () => {
    const { buf } = mk();
    for (let q = 0; q < 3; q++) buf.push(makePacket(q, T0), T0 + q * FRAME_MS + 40);
    // The host clock steps +500 ms from seq 5 onward: the first post-step packet re-anchors.
    for (let q = 5; q < 15; q++) buf.push(makePacket(q, T0, { clockStepMs: 500 }), T0 + q * FRAME_MS + 40);
    const resyncs = buf.stats().resyncs;
    // seq 4 (pre-step) was delayed ~1 s: it is long past its playout window.
    const out = buf.push(makePacket(4, T0), T0 + 4 * FRAME_MS + 1000);
    expect(out).toBe("stale");
    expect(buf.stats().resyncs).toBe(resyncs);
    // The queued post-step frames survive: pulling later still yields audio, not a refill.
    // seq 5 is stamped T0+600 after the step; it plays at +D.
    const t = T0 + 5 * FRAME_MS + 500 + D;
    const pulled = Array.from({ length: 8 }, (_, i) => buf.pull(t + i * FRAME_MS));
    expect(pulled.some((r) => r.kind === "audio")).toBe(true);
  });

  test("host clock step (+500 ms timestamps) triggers a resync and recovers", () => {
    const frames = 500;
    const unshifted = simulateNetwork(makeStream(frames, T0), { baseMs: 40 }, mulberry32(5));
    const arrivals = unshifted.map((a) =>
      a.packet.seq >= 200
        ? { ...a, packet: makePacket(a.packet.seq, T0, { clockStepMs: 500 }) }
        : a,
    );
    const { buf, events } = mk();
    const log = runNode(buf, arrivals, { startMs: T0, endMs: T0 + frames * FRAME_MS + 1200 });
    expect(events.some((e) => e.type === "resync")).toBe(true);
    const settle = T0 + 200 * FRAME_MS + 500 + D + 600;
    const tail = log.filter((l) => l.t > settle && l.t < T0 + frames * FRAME_MS + 500);
    expect(kinds(tail)).toEqual(new Set(["audio"]));
    expect(Math.abs(tail[0]!.res.positionMs - (tail[0]!.t - D))).toBeLessThan(1.5);
  });

  test("queue is bounded during a long stall (no unbounded memory)", () => {
    const { buf } = mk();
    for (let k = 0; k < 3000; k++) buf.push(makePacket(k, T0), T0 + k * FRAME_MS + 40);
    const s = buf.stats();
    expect(s.queueFrames).toBeLessThanOrEqual(200);
    expect(s.overflow).toBeGreaterThan(2000);
  });
});

// ───────────────────── configurable playout delay ─────────────────────
describe("LiveJitterBuffer: playout delay knob", () => {
  test("raising D mid-stream is a clean, click-free hop that rejoins at the new delay", () => {
    const { buf, events, log } = (() => {
      const m = mk();
      const arrivals = simulateNetwork(makeStream(600, T0), { baseMs: 40 }, mulberry32(9));
      let done = false;
      const log = runNode(m.buf, arrivals, {
        startMs: T0,
        endMs: T0 + 12_600,
        onTick: (t, b) => {
          if (!done && t >= T0 + 5000) {
            done = true;
            b.setPlayoutDelay(350, t);
          }
        },
      });
      return { ...m, log };
    })();
    expect(buf.playoutDelayMs).toBe(350);
    expect(events.some((e) => e.type === "delay-changed")).toBe(true);
    const hopAt = log.findIndex((l) => l.res.kind === "fadeout");
    expect(hopAt).toBeGreaterThan(0);
    const silent = log.slice(hopAt + 1).filter((l, i, a) => l.res.kind === "silence" && a.slice(0, i).every((x) => x.res.kind === "silence"));
    expect(silent.length * FRAME_MS).toBeLessThanOrEqual(100 + 2 * FRAME_MS); // ΔD + slack
    expect(aligned(after(log, T0 + 6500), 350)).toBe(true);
    expect(maxStep(log)).toBeLessThan(0.055);
  });

  test("lowering D skips ahead cleanly and stays aligned", () => {
    const m = mk({ playoutDelayMs: 400 });
    const arrivals = simulateNetwork(makeStream(600, T0), { baseMs: 40 }, mulberry32(9));
    let done = false;
    const log = runNode(m.buf, arrivals, {
      startMs: T0,
      endMs: T0 + 12_600,
      onTick: (t, b) => {
        if (!done && t >= T0 + 5000) {
          done = true;
          b.setPlayoutDelay(200, t);
        }
      },
    });
    expect(aligned(after(log, T0 + 6500), 200)).toBe(true);
    expect(kinds(after(log, T0 + 6500).filter((l) => l.t < T0 + 11_500))).toEqual(new Set(["audio"]));
    expect(maxStep(log)).toBeLessThan(0.055);
  });

  test("changing D during an outage lands aligned to the new delay", () => {
    const m = mk();
    const arrivals = simulateNetwork(
      makeStream(500, T0),
      { baseMs: 40, dropRanges: [[150, 250]] },
      mulberry32(9),
    );
    let done = false;
    const log = runNode(m.buf, arrivals, {
      startMs: T0,
      endMs: T0 + 10_600,
      onTick: (t, b) => {
        if (!done && t >= T0 + 4000) {
          done = true;
          b.setPlayoutDelay(300, t);
        }
      },
    });
    expect(aligned(after(log, T0 + 7000), 300)).toBe(true);
    expect(kinds(after(log, T0 + 7000).filter((l) => l.t < T0 + 9800))).toEqual(new Set(["audio"]));
  });

  test("output-latency offset (BT bridge) makes the node lead by that offset", () => {
    const m = mk({ outputOffsetMs: 10 });
    const arrivals = simulateNetwork(makeStream(300, T0), { baseMs: 40 }, mulberry32(2));
    const log = runNode(m.buf, arrivals, { startMs: T0, endMs: T0 + 6000 });
    const l = after(log, T0 + 800).filter((x) => x.res.kind === "audio");
    expect(l.length).toBeGreaterThan(100);
    expect(l.every((x) => Math.abs(x.res.positionMs - (x.t - D + 10)) <= 1.5)).toBe(true);
  });
});

// ───────────────────── drift and multi-node sync ─────────────────────
describe("LiveJitterBuffer: drift and sync", () => {
  for (const ppm of [100, -100]) {
    test(
      `30-minute stream with ${ppm > 0 ? "+" : ""}${ppm} ppm device clock: no cumulative drift, rate within ±0.1%`,
      () => {
        const frames = 90_000;
        // One shared payload: content is irrelevant to drift, and 90k real frames would be ~700 MB.
        const shared = makePacket(0, T0).payload;
        const packets = Array.from({ length: frames }, (_, k) => ({
          seq: k,
          captureHostMs: T0 + k * FRAME_MS,
          sampleIndex: k * N,
          silence: false,
          payload: shared,
        }));
        const { buf } = mk();
        const arrivals = simulateNetwork(packets, { baseMs: 40, jitterMs: 5 }, mulberry32(21));
        let maxErr = 0;
        let minRate = 2;
        let maxRate = 0;
        const log = runNode(buf, arrivals, {
          startMs: T0,
          endMs: T0 + frames * FRAME_MS,
          ppm,
          retainSamples: false,
          onTick: () => {
            const s = buf.stats();
            if (s.played > 500) {
              maxErr = Math.max(maxErr, Math.abs(s.playheadErrorMs));
              minRate = Math.min(minRate, s.rate);
              maxRate = Math.max(maxRate, s.rate);
            }
          },
        });
        expect(log.length).toBeGreaterThan(89_000);
        expect(log[1_000]!.res.samples.length).toBe(0); // aggregate-only: no per-pull arrays retained
        expect(minRate).toBeGreaterThanOrEqual(0.999 - 1e-12);
        expect(maxRate).toBeLessThanOrEqual(1.001 + 1e-12);
        expect(maxErr).toBeLessThan(3);
        expect(buf.stats().concealed).toBe(0);
        expect(buf.stats().rebuffers).toBe(0);
      },
      60_000,
    );
  }

  test("5 nodes with different jitter and clock error stay within 15 ms of each other", () => {
    const profiles: { net: NetOpts; ppm: number }[] = [
      { net: { baseMs: 30, jitterMs: 5 }, ppm: 0 },
      { net: { baseMs: 60, jitterMs: 20 }, ppm: 80 },
      { net: { baseMs: 120, jitterMs: 30 }, ppm: -60 },
      { net: { baseMs: 40, jitterMs: 10 }, ppm: 120 },
      { net: { baseMs: 90, jitterMs: 25 }, ppm: -100 },
    ];
    const frames = 1500;
    const maxAbs = profiles.map((p, i) => {
      const { log } = playNode(frames, p.net, {}, { ppm: p.ppm, seed: 100 + i });
      return Math.max(...after(log, T0 + 6000).filter((l) => l.t < T0 + 29_000).map((l) => Math.abs(l.errorMs)));
    });
    for (let i = 0; i < maxAbs.length; i++) {
      for (let j = i + 1; j < maxAbs.length; j++) {
        expect(maxAbs[i]! + maxAbs[j]!).toBeLessThanOrEqual(15);
      }
    }
  });
});
