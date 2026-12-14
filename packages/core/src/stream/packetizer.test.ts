import { describe, expect, test } from "bun:test";
import {
  FramePacketizer,
  Pcm16Decoder,
  decodeFramePacket,
  encodeFramePacket,
  encodePcm16Payload,
  frameToPacket,
} from "./index";

const N = 960;
const tone = (frames: number, start: number) => {
  const v = new Float32Array(frames * 2);
  for (let i = 0; i < frames; i++) {
    const s = 0.5 * Math.sin((2 * Math.PI * 200 * (start + i)) / 48000);
    v[i * 2] = s;
    v[i * 2 + 1] = s;
  }
  return v;
};

describe("FramePacketizer", () => {
  test("cuts exact 20 ms frames and carries the remainder without losing samples", () => {
    const p = new FramePacketizer();
    const a = p.push(tone(1000, 0), 1000);
    expect(a.length).toBe(1);
    expect(p.bufferedSamples()).toBe(40);
    const b = p.push(tone(1880, 1000), 1000 + 1000 / 48);
    expect(b.length).toBe(2);
    expect(p.bufferedSamples()).toBe(0);
    const all = [...a, ...b].flatMap((f) => Array.from(f.samples));
    expect(all).toEqual(Array.from(tone(2880, 0)));
  });

  test("seq/sampleIndex are contiguous and stamps exact for jittery OS chunking", () => {
    const p = new FramePacketizer();
    const frames = [];
    let t = 5000;
    let i = 0;
    for (const n of [333, 1, 960, 4800, 17, 2000, 960]) {
      frames.push(...p.push(tone(n, i), t));
      i += n;
      t += (n * 1000) / 48000;
    }
    expect(frames.length).toBeGreaterThanOrEqual(8);
    frames.forEach((f, k) => {
      expect(f.seq).toBe(k);
      expect(f.sampleIndex).toBe(k * N);
      expect(Math.abs(f.captureHostMs - (5000 + k * 20))).toBeLessThan(1e-6);
      expect(f.silence || f.discontinuity).toBe(false);
    });
  });

  test("OS callback timing noise (±5 ms) does not perturb stamps", () => {
    const p = new FramePacketizer();
    const noise = [0, 3.1, -2.2, 4.9, -4, 0.7];
    const frames = noise.flatMap((n, k) => p.push(tone(N, k * N), 100 + k * 20 + n));
    frames.forEach((f, k) => expect(Math.abs(f.captureHostMs - (100 + k * 20))).toBeLessThan(1e-6));
    expect(frames.some((f) => f.discontinuity)).toBe(false);
  });

  test("a long stall re-anchors, keeps counting seq/sampleIndex and flags a discontinuity", () => {
    const p = new FramePacketizer();
    p.push(tone(N, 0), 1000);
    const b = p.push(tone(N, N), 1020 + 2000);
    expect(b.length).toBe(1);
    expect(b[0]!.discontinuity).toBe(true);
    expect(b[0]!.seq).toBe(1);
    expect(b[0]!.sampleIndex).toBe(N);
    expect(Math.abs(b[0]!.captureHostMs - 3020)).toBeLessThan(1e-6);
  });

  test("silence frames continue the timeline", () => {
    const p = new FramePacketizer();
    p.push(tone(N, 0), 1000);
    const s = p.pushSilence(3);
    expect(s.map((f) => f.seq)).toEqual([1, 2, 3]);
    expect(s.every((f) => f.silence && f.samples.every((v) => v === 0))).toBe(true);
    expect(Math.abs(s[2]!.captureHostMs - 1060)).toBeLessThan(1e-6);
    const next = p.push(tone(N, 4 * N), 1080);
    expect(next[0]!.seq).toBe(4);
  });

  test("ensureAnchor starts a timeline for a silent source and nextCaptureMs tracks it", () => {
    const p = new FramePacketizer();
    expect(p.nextCaptureMs()).toBeNull();
    p.ensureAnchor(500);
    expect(p.nextCaptureMs()).toBe(500);
    p.pushSilence(2);
    expect(p.nextCaptureMs()).toBe(540);
  });

  test("seq wraps at u32 max", () => {
    const p = new FramePacketizer();
    p.setSeqForTest(0xfffffffe);
    expect(p.push(tone(N * 3, 0), 0).map((f) => f.seq)).toEqual([0xfffffffe, 0xffffffff, 0]);
  });

  test("odd trailing sample counts are ignored, not mangled", () => {
    const p = new FramePacketizer();
    expect(p.push(new Float32Array(2 * N + 1), 0).length).toBe(1);
  });
});

describe("frameToPacket + pcm16", () => {
  test("round-trips through the wire format and pcm16 decoder", () => {
    const p = new FramePacketizer();
    const [f] = p.push(tone(N, 0), 1234.5);
    const pkt = frameToPacket(f!, { encode: encodePcm16Payload });
    const back = decodeFramePacket(encodeFramePacket(pkt));
    expect(back.seq).toBe(0);
    expect(back.captureHostMs).toBe(1234.5);
    const dec = new Pcm16Decoder(N * 2).decode(back.payload);
    for (let i = 0; i < dec.length; i += 97) expect(Math.abs(dec[i]! - f!.samples[i]!)).toBeLessThan(1 / 16384);
  });

  test("silence frames carry no payload", () => {
    const p = new FramePacketizer();
    p.ensureAnchor(0);
    const pkt = frameToPacket(p.pushSilence(1)[0]!, { encode: encodePcm16Payload });
    expect(pkt.silence).toBe(true);
    expect(pkt.payload.length).toBe(0);
  });

  test("pcm16 clamps out-of-range samples and conceals by halving", () => {
    const d = new Pcm16Decoder(4);
    const out = d.decode(encodePcm16Payload(new Float32Array([2, -2, 0.5, NaN])));
    expect(out[0]).toBeCloseTo(32767 / 32768, 4);
    expect(out[1]).toBe(-1);
    expect(out[3]).toBe(0);
    expect(d.conceal()[2]).toBeCloseTo(0.25, 3);
    expect(() => d.decode(new Uint8Array(3))).toThrow();
    d.reset();
    expect(d.conceal().every((v) => v === 0)).toBe(true);
  });
});
