/// <reference types="bun" />
import { describe, expect, test } from "bun:test";

import { NetworkGuard } from "../lan/networkGuard";
import { BleSocket } from "../ble/BleSocket";
import { encodeFrame, FRAME_TEXT } from "../ble/frame";
import { createFakeBleLink } from "../testing/fakeBleLink";
import { SignalingClient } from "./SignalingClient";

const enc = new TextEncoder();

describe("SignalingClient over a Bluetooth link", () => {
  test("connects through the socket factory and sends a room.join as a text frame", async () => {
    const link = createFakeBleLink();
    const client = new SignalingClient({
      url: "ble://AB2C",
      socketFactory: (url) => new BleSocket(url, link),
    });
    const p = client.connect();
    link.emitOpen();
    await p;
    expect(client.connected).toBe(true);
    client.send({ type: "room.join", code: "AB2C" });
    expect(link.written).toHaveLength(1);
    expect(link.written[0]![0]).toBe(FRAME_TEXT);
  });

  test("a server message arriving over the link reaches handlers", async () => {
    const link = createFakeBleLink();
    const client = new SignalingClient({ url: "ble://AB2C", socketFactory: (u) => new BleSocket(u, link) });
    const got: string[] = [];
    client.onMessage((m) => got.push(m.type));
    const p = client.connect();
    link.emitOpen();
    await p;
    const msg = { v: 1, type: "room.closed", code: "AB2C", reason: "host_left" };
    link.emitData(encodeFrame(FRAME_TEXT, enc.encode(JSON.stringify(msg))));
    expect(got).toEqual(["room.closed"]);
  });
});

describe("NetworkGuard and ble:// URLs", () => {
  test("local-only mode allows a Bluetooth link: no internet is involved", () => {
    expect(() => NetworkGuard.localOnly().checkUrl("ble://AB2C")).not.toThrow();
  });
  test("local-only mode still blocks the internet", () => {
    expect(() => NetworkGuard.localOnly().checkUrl("wss://example.com/ws")).toThrow();
  });
});
