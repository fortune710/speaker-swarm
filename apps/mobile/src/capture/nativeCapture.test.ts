/// <reference types="bun" />
import { describe, expect, test } from "bun:test";

import { base64ToBytes } from "./nativeCapture";

describe("base64ToBytes", () => {
  test("decodes padded and unpadded base64", () => {
    expect(Array.from(base64ToBytes("AQID"))).toEqual([1, 2, 3]);
    expect(Array.from(base64ToBytes("AQI="))).toEqual([1, 2]);
    expect(Array.from(base64ToBytes("AQ=="))).toEqual([1]);
    expect(Array.from(base64ToBytes("AQI"))).toEqual([1, 2]);
  });

  test("empty and invalid input give an empty buffer, never a throw", () => {
    expect(base64ToBytes("").length).toBe(0);
    expect(base64ToBytes("!!!").length).toBe(0);
  });

  test("round-trips a full 20 ms frame", () => {
    const frame = new Uint8Array(3840).map((_, i) => i % 251);
    const b64 = Buffer.from(frame).toString("base64");
    expect(Array.from(base64ToBytes(b64))).toEqual(Array.from(frame));
  });
});
