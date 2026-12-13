import { describe, expect, test } from "bun:test";
import { Pcm16Decoder, type FramePacket } from "@swarm/core/stream";
import { OpusTranscoder, opusPlaybackSupported, type AudioDataLike, type TranscoderDeps } from "./OpusTranscoder";

const N = 960;

class FakeDecoder {
  state = "unconfigured";
  closed = false;
  queue: { timestamp: number; data: Uint8Array }[] = [];
  cfg: unknown;
  constructor(
    readonly init: { output: (d: AudioDataLike) => void; error: (e: Error) => void },
    readonly behavior: { failOn?: (data: Uint8Array) => boolean; hold?: boolean } = {},
  ) {}
  configure(c: unknown) {
    this.cfg = c;
    this.state = "configured";
  }
  decode(chunk: unknown) {
    const c = chunk as { timestamp: number; data: Uint8Array };
    if (this.behavior.failOn?.(c.data)) {
      this.init.error(new Error("EncodingError"));
      this.state = "closed";
      return;
    }
    this.queue.push(c);
    if (!this.behavior.hold) this.flush();
  }
  flush() {
    for (const c of this.queue.splice(0)) {
      // payload byte 0 = amplitude*100, planar output
      const amp = c.data[0]! / 100;
      this.init.output({
        numberOfFrames: N,
        numberOfChannels: 2,
        timestamp: c.timestamp,
        copyTo: (dest) => dest.fill(amp),
        close: () => {},
      });
    }
  }
  close() {
    this.closed = true;
    this.state = "closed";
  }
}

function setup(behavior: ConstructorParameters<typeof FakeDecoder>[1] = {}) {
  const out: FramePacket[] = [];
  const errs: Error[] = [];
  let dec!: FakeDecoder;
  let made = 0;
  const deps: TranscoderDeps = {
    createDecoder: (init) => {
      made++;
      return (dec = new FakeDecoder(init, behavior));
    },
    createChunk: (i) => i,
  };
  const t = new OpusTranscoder(deps, (p) => out.push(p), (e) => errs.push(e));
  return { t, out, errs, dec: () => dec, made: () => made };
}
const pkt = (seq: number, amp = 50, silence = false): FramePacket => ({
  seq,
  captureHostMs: 1000 + seq * 20,
  sampleIndex: seq * N,
  silence,
  payload: silence ? new Uint8Array(0) : new Uint8Array([amp, 1, 2, 3]),
});

describe("OpusTranscoder", () => {
  test("decodes to a pcm16 packet that keeps seq and timestamps", () => {
    const { t, out, dec } = setup();
    t.push(pkt(5, 50));
    expect(out.length).toBe(1);
    expect(out[0]!.seq).toBe(5);
    expect(out[0]!.captureHostMs).toBe(1100);
    expect(out[0]!.sampleIndex).toBe(5 * N);
    const pcm = new Pcm16Decoder(N * 2).decode(out[0]!.payload);
    expect(pcm.length).toBe(N * 2);
    expect(pcm[0]).toBeCloseTo(0.5, 3);
    expect(dec().cfg).toEqual({ codec: "opus", sampleRate: 48000, numberOfChannels: 2 });
  });

  test("interleaves the planar output L,R,L,R", () => {
    const out: FramePacket[] = [];
    const deps: TranscoderDeps = {
      createDecoder: (init) => ({
        state: "configured",
        configure() {},
        close() {},
        decode(c: unknown) {
          init.output({
            numberOfFrames: 2,
            numberOfChannels: 2,
            timestamp: (c as { timestamp: number }).timestamp,
            copyTo: (d, o) => d.set(o.planeIndex === 0 ? [0.25, 0.5] : [-0.25, -0.5]),
            close() {},
          });
        },
      }),
      createChunk: (i) => i,
    };
    new OpusTranscoder(deps, (p) => out.push(p)).push(pkt(0));
    const v = new Pcm16Decoder(4).decode(out[0]!.payload);
    expect(Array.from(v).map((x) => Math.round(x * 100) / 100)).toEqual([0.25, -0.25, 0.5, -0.5]);
  });

  test("silence frames pass straight through with no decode", () => {
    const { t, out, dec } = setup();
    t.push(pkt(0, 0, true));
    expect(out).toEqual([expect.objectContaining({ seq: 0, silence: true })]);
    expect(dec()?.queue.length ?? 0).toBe(0);
  });

  test("output order follows input order even when decode completes later", () => {
    const { t, out, dec } = setup({ hold: true });
    t.push(pkt(1));
    t.push(pkt(2));
    t.push(pkt(3));
    expect(out.length).toBe(0);
    expect(t.pending).toBe(3);
    dec().flush();
    expect(out.map((p) => p.seq)).toEqual([1, 2, 3]);
    expect(t.pending).toBe(0);
  });

  test("seq wraparound and large seqs keep unique timestamps", () => {
    const { t, out } = setup();
    for (const s of [0xfffffffe, 0xffffffff, 0, 1]) t.push(pkt(s));
    expect(out.map((p) => p.seq)).toEqual([0xfffffffe, 0xffffffff, 0, 1]);
  });

  test("a corrupt packet is dropped, reported, and the next frames still play (decoder recreated)", () => {
    const { t, out, errs, made } = setup({ failOn: (d) => d[0] === 99 });
    t.push(pkt(0, 50));
    t.push(pkt(1, 99)); // corrupt
    t.push(pkt(2, 50));
    expect(out.map((p) => p.seq)).toEqual([0, 2]);
    expect(errs.length).toBe(1);
    expect(made()).toBe(2);
  });

  test("close releases the decoder, ignores later pushes and is idempotent", () => {
    const { t, out, dec } = setup();
    t.push(pkt(0));
    t.close();
    t.close();
    t.push(pkt(1));
    expect(dec().closed).toBe(true);
    expect(out.length).toBe(1);
  });

  test("a backlog beyond the bound is dropped oldest-first, not queued forever", () => {
    const { t, out, dec } = setup({ hold: true });
    for (let i = 0; i < 300; i++) t.push(pkt(i));
    expect(t.pending).toBeLessThanOrEqual(100);
    dec().flush();
    expect(out.length).toBeLessThanOrEqual(100);
    expect(out.at(-1)!.seq).toBe(299);
  });

  test("feature detection", () => {
    expect(opusPlaybackSupported({})).toBe(false);
    expect(opusPlaybackSupported({ AudioDecoder: function () {}, EncodedAudioChunk: function () {} })).toBe(true);
    expect(opusPlaybackSupported({ AudioDecoder: function () {} })).toBe(false);
  });
});
