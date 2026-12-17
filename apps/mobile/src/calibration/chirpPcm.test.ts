/// <reference types="bun" />
import { describe, expect, test } from "bun:test";

import { monoToPcm16Stereo } from "./chirpPcm";

describe("monoToPcm16Stereo", () => {
  test("duplicates each sample to both channels as little-endian int16", () => {
    const out = monoToPcm16Stereo(new Float32Array([0, 0.5, -0.5]));
    const v = new DataView(out.buffer, out.byteOffset, out.byteLength);
    expect(out.byteLength).toBe(12);
    expect(v.getInt16(0, true)).toBe(0);
    expect(v.getInt16(4, true)).toBe(16384);
    expect(v.getInt16(6, true)).toBe(16384);
    expect(v.getInt16(8, true)).toBe(-16384);
  });

  test("clips instead of wrapping", () => {
    const out = monoToPcm16Stereo(new Float32Array([2, -2]));
    const v = new DataView(out.buffer, out.byteOffset, out.byteLength);
    expect(v.getInt16(0, true)).toBe(32767);
    expect(v.getInt16(4, true)).toBe(-32768);
  });
});
