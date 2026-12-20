/// <reference types="bun" />
import { describe, expect, test } from "bun:test";

import { encodeFrame, FrameDecoder, FRAME_BINARY, FRAME_MAX_PAYLOAD, FRAME_TEXT, type Frame } from "./frame";

const bytes = (...n: number[]) => Uint8Array.from(n);

describe("encodeFrame", () => {
  test("is a type byte, a 4-byte big-endian length, then the payload", () => {
    expect(Array.from(encodeFrame(FRAME_TEXT, bytes(0x68, 0x69)))).toEqual([0, 0, 0, 0, 2, 0x68, 0x69]);
    expect(Array.from(encodeFrame(FRAME_BINARY, bytes(9)))).toEqual([1, 0, 0, 0, 1, 9]);
  });

  test("an empty payload is valid", () => {
    expect(Array.from(encodeFrame(FRAME_TEXT, new Uint8Array(0)))).toEqual([0, 0, 0, 0, 0]);
  });

  test("a payload over 64 KiB is refused", () => {
    expect(() => encodeFrame(FRAME_BINARY, new Uint8Array(FRAME_MAX_PAYLOAD + 1))).toThrow();
    expect(encodeFrame(FRAME_BINARY, new Uint8Array(FRAME_MAX_PAYLOAD)).length).toBe(FRAME_MAX_PAYLOAD + 5);
  });
});

describe("FrameDecoder", () => {
  test("decodes whole frames", () => {
    const d = new FrameDecoder();
    const out = d.push(encodeFrame(FRAME_TEXT, bytes(1, 2, 3)));
    expect(out).toEqual<Frame[]>([{ type: FRAME_TEXT, payload: bytes(1, 2, 3) }]);
  });

  test("reassembles a frame split at every possible boundary, including inside the header", () => {
    const wire = encodeFrame(FRAME_BINARY, bytes(5, 6, 7, 8));
    for (let cut = 1; cut < wire.length; cut++) {
      const d = new FrameDecoder();
      const first = d.push(wire.slice(0, cut));
      const second = d.push(wire.slice(cut));
      expect([...first, ...second]).toEqual<Frame[]>([{ type: FRAME_BINARY, payload: bytes(5, 6, 7, 8) }]);
    }
  });

  test("one chunk may carry several frames, and a trailing partial one waits", () => {
    const a = encodeFrame(FRAME_TEXT, bytes(1));
    const b = encodeFrame(FRAME_BINARY, bytes(2, 2));
    const c = encodeFrame(FRAME_TEXT, bytes(3, 3, 3));
    const d = new FrameDecoder();
    const joined = new Uint8Array([...a, ...b, ...c.slice(0, 4)]);
    expect(d.push(joined).map((f) => f.payload.length)).toEqual([1, 2]);
    expect(d.push(c.slice(4)).map((f) => f.payload.length)).toEqual([3]);
  });

  test("byte-at-a-time delivery still decodes", () => {
    const wire = encodeFrame(FRAME_TEXT, bytes(1, 2, 3));
    const d = new FrameDecoder();
    const frames: Frame[] = [];
    for (const b of wire) frames.push(...d.push(bytes(b)));
    expect(frames).toHaveLength(1);
  });

  test("an unknown type is a protocol error and the decoder stays failed", () => {
    const d = new FrameDecoder();
    expect(() => d.push(bytes(7, 0, 0, 0, 0))).toThrow(/type/i);
    expect(() => d.push(encodeFrame(FRAME_TEXT, bytes(1)))).toThrow();
  });

  test("a length over 64 KiB is a protocol error before any payload arrives", () => {
    const d = new FrameDecoder();
    expect(() => d.push(bytes(1, 0, 1, 0, 1))).toThrow(/length|large/i);
  });
});
