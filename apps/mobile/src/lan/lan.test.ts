/// <reference types="bun" />
import { beforeEach, describe, expect, test } from "bun:test";

import { FakeTimers } from "../playback/FakeTimers";
import {
  buildTxt,
  createLanPrepare,
  LanRooms,
  lanSignalingUrl,
  parseTxt,
  truncateUtf8,
  type LanRoom,
} from "./lan";

describe("TXT records (same shape as desktop swarm-relay)", () => {
  test("build carries code, name and the heartbeat counter", () => {
    expect(buildTxt({ code: "AB2C", name: "Kitchen", beat: 3 })).toEqual({ code: "AB2C", name: "Kitchen", hb: "3" });
  });

  test("a certificate fingerprint and plain-ws flag are optional extras", () => {
    expect(buildTxt({ code: "AB2C", name: "x", beat: 0, fingerprint: "ab".repeat(32), tls: false })).toMatchObject({
      fp: "ab".repeat(32),
      tls: "0",
    });
  });

  test("the name is cut on a UTF-8 boundary to fit a 255-byte TXT entry", () => {
    const long = "é".repeat(200);
    const txt = buildTxt({ code: "AB2C", name: long, beat: 0 });
    expect(new TextEncoder().encode(txt.name!).length).toBeLessThanOrEqual(250);
    expect(/^é+$/.test(txt.name!)).toBe(true);
    expect(truncateUtf8("short", 250)).toBe("short");
    expect(truncateUtf8("a".repeat(300), 250).length).toBe(250);
  });

  test("parse requires a code; missing name is empty; defaults to TLS", () => {
    expect(parseTxt({ name: "x" })).toBeNull();
    expect(parseTxt({ code: "" })).toBeNull();
    expect(parseTxt({ code: "AB2C" })).toEqual({ code: "AB2C", name: "", tls: true, fingerprint: undefined });
    expect(parseTxt({ code: "AB2C", name: "K", tls: "0", fp: "ff" })).toEqual({
      code: "AB2C",
      name: "K",
      tls: false,
      fingerprint: "ff",
    });
  });

  test("an invalid room code in TXT is ignored", () => {
    expect(parseTxt({ code: "ab" })).toBeNull();
    expect(parseTxt({ code: "ABCDE" })).toBeNull();
  });
});

const found = (code: string, host = "192.168.1.5", extra: Record<string, string> = {}) => ({
  fullname: `${code}._swarmspeaker._tcp.local.`,
  host,
  port: 4443,
  txt: { code, name: `Room ${code}`, ...extra },
});

describe("LanRooms", () => {
  let timers: FakeTimers;
  let rooms: LanRooms;
  beforeEach(() => {
    timers = new FakeTimers();
    rooms = new LanRooms({ timers, now: () => timers.now });
    rooms.start();
  });

  test("lists a discovered room with its endpoint", () => {
    rooms.found(found("AB2C"));
    expect(rooms.list()).toEqual([
      { code: "AB2C", name: "Room AB2C", host: "192.168.1.5", port: 4443, tls: true, fingerprint: undefined },
    ]);
  });

  test("rooms are sorted by code and de-duplicated by service name", () => {
    rooms.found(found("K7M2"));
    rooms.found(found("AB2C"));
    rooms.found(found("AB2C", "192.168.1.9"));
    expect(rooms.list().map((r) => [r.code, r.host])).toEqual([
      ["AB2C", "192.168.1.9"],
      ["K7M2", "192.168.1.5"],
    ]);
  });

  test("a room that is not re-announced for 10 s disappears (a crashed host)", () => {
    rooms.found(found("AB2C"));
    timers.advance(9000);
    expect(rooms.list()).toHaveLength(1);
    timers.advance(2000);
    expect(rooms.list()).toHaveLength(0);
  });

  test("the 3 s heartbeat keeps a live room listed", () => {
    rooms.found(found("AB2C", "192.168.1.5", { hb: "0" }));
    for (let i = 1; i <= 6; i++) {
      timers.advance(3000);
      rooms.found(found("AB2C", "192.168.1.5", { hb: String(i) }));
    }
    expect(rooms.list()).toHaveLength(1);
  });

  test("a goodbye removes the room at once", () => {
    rooms.found(found("AB2C"));
    rooms.lost("AB2C._swarmspeaker._tcp.local.");
    expect(rooms.list()).toEqual([]);
  });

  test("announcements without a usable code are ignored", () => {
    rooms.found({ fullname: "x", host: "192.168.1.5", port: 1, txt: { name: "no code" } });
    expect(rooms.list()).toEqual([]);
  });

  test("local-only mode ignores rooms that advertise a public address", () => {
    const local = new LanRooms({ timers, now: () => timers.now, localOnly: true });
    local.start();
    local.found(found("AB2C", "8.8.8.8"));
    local.found(found("K7M2", "192.168.1.5"));
    expect(local.list().map((r) => r.code)).toEqual(["K7M2"]);
  });

  test("stop clears everything and the prune timer", () => {
    rooms.found(found("AB2C"));
    rooms.stop();
    expect(rooms.list()).toEqual([]);
    expect(timers.pendingCount()).toBe(0);
  });

  test("subscribers are told about changes; a throwing one does not break the rest", () => {
    let n = 0;
    rooms.subscribe(() => {
      throw new Error("bad");
    });
    rooms.subscribe(() => n++);
    rooms.found(found("AB2C"));
    expect(n).toBe(1);
  });
});

const room = (over: Partial<LanRoom> = {}): LanRoom => ({
  code: "AB2C",
  name: "K",
  host: "192.168.1.5",
  port: 4443,
  tls: true,
  fingerprint: undefined,
  ...over,
});

describe("lanSignalingUrl", () => {
  test("TLS rooms use wss, plain rooms ws, IPv6 hosts are bracketed", () => {
    expect(lanSignalingUrl(room())).toBe("wss://192.168.1.5:4443/ws");
    expect(lanSignalingUrl(room({ tls: false }))).toBe("ws://192.168.1.5:4443/ws");
    expect(lanSignalingUrl(room({ host: "fe80::1" }))).toBe("wss://[fe80::1]:4443/ws");
  });
});

describe("createLanPrepare (trust path for a self-signed LAN relay)", () => {
  test("a wss relay with a fingerprint is pinned before the socket opens", async () => {
    const pinned: string[][] = [];
    const prepare = createLanPrepare(room({ fingerprint: "ab".repeat(32) }), async (h, p, fp) => void pinned.push([h, String(p), fp]));
    await prepare("wss://192.168.1.5:4443/ws");
    expect(pinned).toEqual([["192.168.1.5", "4443", "ab".repeat(32)]]);
  });

  test("a wss relay with no fingerprint is refused rather than trusted blindly", async () => {
    const prepare = createLanPrepare(room(), async () => {});
    await expect(prepare("wss://192.168.1.5:4443/ws")).rejects.toThrow(/fingerprint/i);
  });

  test("a plain ws relay needs no pin", async () => {
    let called = false;
    const prepare = createLanPrepare(room({ tls: false }), async () => void (called = true));
    await prepare("ws://192.168.1.5:4443/ws");
    expect(called).toBe(false);
  });

  test("other URLs (the cloud server) are never pinned to the LAN certificate", async () => {
    let called = false;
    const prepare = createLanPrepare(room({ fingerprint: "ab".repeat(32) }), async () => void (called = true));
    await prepare("wss://swarm.example.com/ws");
    expect(called).toBe(false);
  });

  test("if native pinning fails the join fails closed", async () => {
    const prepare = createLanPrepare(room({ fingerprint: "ab".repeat(32) }), async () => {
      throw new Error("pinning unsupported");
    });
    await expect(prepare("wss://192.168.1.5:4443/ws")).rejects.toThrow("pinning unsupported");
  });
});
