/// <reference types="bun" />
import { beforeEach, describe, expect, test } from "bun:test";

import { FakeTimers } from "../playback/FakeTimers";
import { createFakeBleRadio, type FakeBleRadio } from "../testing/fakeBleRadio";
import { advertUuid } from "./ble";
import { createHostAdvertiser } from "./hostAdvertiser";
import { NearbyRooms } from "./NearbyRooms";

let radio: FakeBleRadio;
let timers: FakeTimers;
let rooms: NearbyRooms;

beforeEach(() => {
  radio = createFakeBleRadio();
  timers = new FakeTimers();
  rooms = new NearbyRooms({ radio, timers, now: () => timers.now });
});

describe("NearbyRooms", () => {
  test("lists a room within 5 s of hearing it, resolved to its code", async () => {
    await rooms.start();
    expect(rooms.getSnapshot().status).toBe("scanning");
    radio.sight(advertUuid("AB2C"), -60);
    timers.advance(1000);
    expect(rooms.getSnapshot().rooms).toEqual([{ code: "AB2C", rssi: -60, lastSeenMs: 100_000, mode: "cloud" }]);
  });

  test("a Bluetooth-link room is listed with the bluetooth mode", async () => {
    await rooms.start();
    radio.sight(advertUuid("AB2C", "bluetooth"), -60);
    expect(rooms.getSnapshot().rooms[0]).toMatchObject({ code: "AB2C", mode: "bluetooth" });
  });

  test("the same room heard repeatedly is one entry, with the latest RSSI", async () => {
    await rooms.start();
    radio.sight(advertUuid("AB2C"), -70);
    radio.sight(advertUuid("AB2C"), -55);
    expect(rooms.getSnapshot().rooms).toHaveLength(1);
    expect(rooms.getSnapshot().rooms[0]!.rssi).toBe(-55);
  });

  test("closer rooms (stronger RSSI) sort first; RSSI is only a hint", async () => {
    await rooms.start();
    radio.sight(advertUuid("AB2C"), -80);
    radio.sight(advertUuid("K7M2"), -50);
    expect(rooms.getSnapshot().rooms.map((r) => r.code)).toEqual(["K7M2", "AB2C"]);
  });

  test("a room not heard for 10 s disappears", async () => {
    await rooms.start();
    radio.sight(advertUuid("AB2C"), -60);
    timers.advance(9000);
    expect(rooms.getSnapshot().rooms).toHaveLength(1);
    timers.advance(2000);
    expect(rooms.getSnapshot().rooms).toHaveLength(0);
  });

  test("adverts that are not ours, or do not resolve to a code, are ignored", async () => {
    await rooms.start();
    radio.sight("0000180f-0000-1000-8000-00805f9b34fb", -40);
    radio.sight("5357524d-5350-4b52-8000-0000ffffff00", -40);
    expect(rooms.getSnapshot().rooms).toEqual([]);
  });

  test("denied permission: unavailable with a reason, and the radio never scans", async () => {
    radio.setPermission(false);
    await rooms.start();
    expect(rooms.getSnapshot()).toMatchObject({ status: "unavailable", reason: "permission-denied", rooms: [] });
    expect(radio.scanning).toBe(false);
  });

  test("Bluetooth off and no BLE hardware are their own reasons", async () => {
    radio.setState("poweredOff");
    await rooms.start();
    expect(rooms.getSnapshot()).toMatchObject({ status: "unavailable", reason: "bluetooth-off" });
    radio.setState("unsupported");
    await rooms.start();
    expect(rooms.getSnapshot()).toMatchObject({ status: "unavailable", reason: "unsupported" });
  });

  test("iOS-style unauthorized state is treated as denied", async () => {
    radio.setState("unauthorized");
    await rooms.start();
    expect(rooms.getSnapshot()).toMatchObject({ status: "unavailable", reason: "permission-denied" });
  });

  test("scanning stops in the background and resumes in the foreground", async () => {
    await rooms.start();
    rooms.setForeground(false);
    expect(radio.scanning).toBe(false);
    radio.sight(advertUuid("AB2C"), -60); // ignored: not scanning
    rooms.setForeground(true);
    expect(radio.scanning).toBe(true);
    expect(radio.scanStarts).toBe(2);
  });

  test("stop clears the list, the prune timer and the radio", async () => {
    await rooms.start();
    radio.sight(advertUuid("AB2C"), -60);
    rooms.stop();
    expect(radio.scanning).toBe(false);
    expect(rooms.getSnapshot()).toMatchObject({ status: "idle", rooms: [] });
    expect(timers.pendingCount()).toBe(0);
  });

  test("subscribers hear every change; a throwing one does not break the rest", async () => {
    const seen: number[] = [];
    rooms.subscribe(() => {
      throw new Error("bad");
    });
    rooms.subscribe((s) => seen.push(s.rooms.length));
    await rooms.start();
    radio.sight(advertUuid("AB2C"), -60);
    expect(seen.at(-1)).toBe(1);
  });
});

const flush = () => new Promise<void>((r) => setTimeout(r, 0));

describe("NearbyRooms review follow-ups", () => {
  test("a denial that settles after the first check flips to the permission fallback", async () => {
    radio.setState("unknown"); // the Bluetooth prompt is still open
    await rooms.start();
    expect(rooms.getSnapshot().status).toBe("scanning");
    radio.setState("unauthorized"); // the user said no
    timers.advance(2000);
    await flush();
    expect(rooms.getSnapshot()).toMatchObject({ status: "unavailable", reason: "permission-denied", rooms: [] });
    expect(radio.scanning).toBe(false);
  });

  test("Bluetooth turned off mid-scan is reported", async () => {
    await rooms.start();
    radio.setState("poweredOff");
    timers.advance(2000);
    await flush();
    expect(rooms.getSnapshot()).toMatchObject({ status: "unavailable", reason: "bluetooth-off" });
  });

  test("returning to the foreground rechecks an unavailable radio and resumes scanning", async () => {
    radio.setState("poweredOff");
    await rooms.start();
    expect(rooms.getSnapshot().status).toBe("unavailable");
    radio.setState("poweredOn"); // the user turned Bluetooth on in Settings
    rooms.setForeground(false);
    rooms.setForeground(true);
    await flush();
    expect(rooms.getSnapshot().status).toBe("scanning");
    expect(radio.scanning).toBe(true);
  });

  test("rooms that expired while backgrounded are dropped before scanning resumes", async () => {
    await rooms.start();
    radio.sight(advertUuid("AB2C"), -60);
    rooms.setForeground(false);
    timers.advance(60_000);
    rooms.setForeground(true);
    expect(rooms.getSnapshot().rooms).toEqual([]);
  });

  test("rooms still fresh after a short background stay listed", async () => {
    await rooms.start();
    radio.sight(advertUuid("AB2C"), -60);
    rooms.setForeground(false);
    timers.advance(3000);
    rooms.setForeground(true);
    expect(rooms.getSnapshot().rooms.map((r) => r.code)).toEqual(["AB2C"]);
  });

  test("a flood of distinct unknown adverts costs at most one code search per second", async () => {
    let walks = 0;
    const limited = new NearbyRooms({
      radio,
      timers,
      now: () => timers.now,
      resolver: {
        cached: () => undefined,
        resolve: () => {
          walks++;
          return null;
        },
      },
    });
    await limited.start();
    for (let i = 0; i < 50; i++) radio.sight(`5357524d-5350-4b52-8000-0000${(0xabcd0000 + i).toString(16)}`, -50);
    expect(walks).toBe(1);
    timers.advance(1000);
    radio.sight("5357524d-5350-4b52-8000-0000abce0001", -50);
    expect(walks).toBe(2);
  });

  test("an already-resolved hash is never rate limited", async () => {
    let walks = 0;
    const limited = new NearbyRooms({
      radio,
      timers,
      now: () => timers.now,
      resolver: { cached: () => "AB2C", resolve: () => {
          walks++;
          return null;
        },
      },
    });
    await limited.start();
    for (let i = 0; i < 10; i++) radio.sight(advertUuid("AB2C"), -50);
    expect(walks).toBe(0);
    expect(limited.getSnapshot().rooms).toHaveLength(1);
  });
});

describe("host advertiser", () => {
  test("advertises only the room's UUID, and stops on request", () => {
    const stop = createHostAdvertiser(radio, "AB2C");
    expect(radio.advertising).toBe(advertUuid("AB2C"));
    stop();
    expect(radio.advertising).toBeNull();
  });
});
