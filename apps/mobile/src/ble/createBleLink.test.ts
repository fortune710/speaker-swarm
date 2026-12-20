/// <reference types="bun" />
import { describe, expect, test } from "bun:test";

import { bytesToBase64, base64ToBytes } from "../capture/base64";
import { createBleLink, type NativeBleLink } from "./createBleLink";

function fakeNative() {
  const open = new Set<() => void>();
  const data = new Set<(b64: string) => void>();
  const close = new Set<(r?: string) => void>();
  const calls: string[] = [];
  const native: NativeBleLink = {
    open: (c) => void calls.push(`open:${c}`),
    write: (b64) => void calls.push(`write:${b64}`),
    close: () => void calls.push("close"),
    onOpen: (l) => (open.add(l), () => void open.delete(l)),
    onData: (l) => (data.add(l), () => void data.delete(l)),
    onClose: (l) => (close.add(l), () => void close.delete(l)),
  };
  return { native, calls, emit: { open: () => [...open].forEach((l) => l()), data: (s: string) => [...data].forEach((l) => l(s)), close: (r?: string) => [...close].forEach((l) => l(r)) } };
}

describe("bytesToBase64", () => {
  test("round-trips every length 0..8 and matches known values", () => {
    for (let n = 0; n <= 8; n++) {
      const b = Uint8Array.from({ length: n }, (_, i) => (i * 37 + 5) & 0xff);
      expect(Array.from(base64ToBytes(bytesToBase64(b)))).toEqual(Array.from(b));
    }
    expect(bytesToBase64(Uint8Array.from([104, 105]))).toBe("aGk=");
    expect(bytesToBase64(new Uint8Array(0))).toBe("");
  });
});

describe("createBleLink", () => {
  test("is null on a binary without the native link", () => {
    expect(createBleLink(null)).toBeNull();
  });

  test("passes the room code through and encodes writes as base64", () => {
    const { native, calls } = fakeNative();
    const link = createBleLink(native)!;
    link.open("AB2C");
    link.write(Uint8Array.from([104, 105]));
    link.close();
    expect(calls).toEqual(["open:AB2C", "write:aGk=", "close"]);
  });

  test("decodes incoming base64 data to bytes and forwards open and close", () => {
    const { native, emit } = fakeNative();
    const link = createBleLink(native)!;
    const seen: string[] = [];
    link.onOpen(() => seen.push("open"));
    link.onData((b) => seen.push(`data:${Array.from(b).join(",")}`));
    link.onClose((r) => seen.push(`close:${r ?? ""}`));
    emit.open();
    emit.data("aGk=");
    emit.close("lost");
    expect(seen).toEqual(["open", "data:104,105", "close:lost"]);
  });
});
