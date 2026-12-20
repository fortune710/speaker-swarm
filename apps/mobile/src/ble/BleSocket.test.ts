/// <reference types="bun" />
import { describe, expect, test } from "bun:test";

import { BleSocket, parseBleUrl } from "./BleSocket";
import { encodeFrame, FRAME_BINARY, FRAME_TEXT } from "./frame";
import { createFakeBleLink } from "../testing/fakeBleLink";

const enc = new TextEncoder();
const dec = new TextDecoder();

function open() {
  const link = createFakeBleLink();
  const ws = new BleSocket("ble://AB2C", link);
  const events: string[] = [];
  const texts: string[] = [];
  const bins: ArrayBuffer[] = [];
  ws.onopen = () => events.push("open");
  ws.onclose = () => events.push("close");
  ws.onmessage = (ev) => {
    if (typeof ev.data === "string") texts.push(ev.data);
    else bins.push(ev.data as ArrayBuffer);
  };
  return { link, ws, events, texts, bins };
}

describe("parseBleUrl", () => {
  test("ble://CODE gives the room code, anything else is rejected", () => {
    expect(parseBleUrl("ble://ab2c")).toBe("AB2C");
    expect(parseBleUrl("ws://ab2c")).toBeNull();
    expect(parseBleUrl("ble://")).toBeNull();
  });
});

describe("BleSocket", () => {
  test("starts connecting, asks the radio for the room, and opens when the link opens", () => {
    const { link, ws, events } = open();
    expect(ws.readyState).toBe(0);
    expect(link.opened).toEqual(["AB2C"]);
    link.emitOpen();
    expect(ws.readyState).toBe(1);
    expect(events).toEqual(["open"]);
  });

  test("a text message is sent as one text frame; binary as one binary frame", () => {
    const { link, ws } = open();
    link.emitOpen();
    ws.send('{"v":1}');
    ws.send(new Uint8Array([9, 8]).buffer);
    expect(link.written[0]).toEqual(encodeFrame(FRAME_TEXT, enc.encode('{"v":1}')));
    expect(link.written[1]).toEqual(encodeFrame(FRAME_BINARY, new Uint8Array([9, 8])));
  });

  test("sending before the link is open throws, like a WebSocket", () => {
    const { ws } = open();
    expect(() => ws.send("x")).toThrow();
  });

  test("incoming chunks are reassembled into text and binary messages", () => {
    const { link, texts, bins } = open();
    link.emitOpen();
    const a = encodeFrame(FRAME_TEXT, enc.encode("hello"));
    const b = encodeFrame(FRAME_BINARY, new Uint8Array([1, 2, 3]));
    const all = new Uint8Array([...a, ...b]);
    link.emitData(all.slice(0, 3));
    link.emitData(all.slice(3, a.length + 2));
    link.emitData(all.slice(a.length + 2));
    expect(texts).toEqual(["hello"]);
    expect(bins).toHaveLength(1);
    expect(Array.from(new Uint8Array(bins[0]!))).toEqual([1, 2, 3]);
    expect(dec.decode(enc.encode(texts[0]!))).toBe("hello");
  });

  test("a protocol error closes the link and the socket", () => {
    const { link, ws, events } = open();
    link.emitOpen();
    link.emitData(new Uint8Array([7, 0, 0, 0, 0]));
    expect(ws.readyState).toBe(3);
    expect(link.closed).toBe(1);
    expect(events).toEqual(["open", "close"]);
  });

  test("the radio closing the link closes the socket once", () => {
    const { link, ws, events } = open();
    link.emitOpen();
    link.emitClose("out of range");
    link.emitClose("again");
    expect(ws.readyState).toBe(3);
    expect(events).toEqual(["open", "close"]);
  });

  test("a link that never opens closes the socket without ever opening it", () => {
    const { link, ws, events } = open();
    link.emitClose("not found");
    expect(ws.readyState).toBe(3);
    expect(events).toEqual(["close"]);
  });

  test("close() closes the link and is idempotent", () => {
    const { link, ws, events } = open();
    link.emitOpen();
    ws.close();
    ws.close();
    expect(link.closed).toBe(1);
    expect(events).toEqual(["open", "close"]);
  });
});
