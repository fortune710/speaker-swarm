import { describe, expect, test } from "bun:test";
import {
  availableHostModes,
  bestTransport,
  isOfflineMode,
  mergeNearby,
  migrateLocalOnly,
  type NearbySighting,
} from "./index";

describe("availableHostModes", () => {
  test("the desktop app can host all three", () => {
    const modes = availableHostModes({ platform: "desktop" });
    expect(modes.map((m) => [m.mode, m.enabled])).toEqual([
      ["cloud", true],
      ["lan", true],
      ["bluetooth", true],
    ]);
  });

  test("a plain browser hosts Cloud only and says why for the others", () => {
    const modes = availableHostModes({ platform: "browser" });
    expect(modes.find((m) => m.mode === "cloud")?.enabled).toBe(true);
    for (const m of modes.filter((m) => m.mode !== "cloud")) {
      expect(m.enabled).toBe(false);
      expect(m.reason).toMatch(/desktop app/i);
    }
  });

  test("a phone hosts nothing in this build of the choice", () => {
    const modes = availableHostModes({ platform: "mobile" });
    expect(modes.every((m) => !m.enabled)).toBe(true);
    expect(modes.every((m) => typeof m.reason === "string" && m.reason.length > 0)).toBe(true);
  });
});

describe("isOfflineMode", () => {
  test("lan and bluetooth make no internet calls; cloud does", () => {
    expect(isOfflineMode("lan")).toBe(true);
    expect(isOfflineMode("bluetooth")).toBe(true);
    expect(isOfflineMode("cloud")).toBe(false);
  });
});

describe("migrateLocalOnly", () => {
  test("the old on flag becomes lan, anything else cloud", () => {
    expect(migrateLocalOnly("1")).toBe("lan");
    expect(migrateLocalOnly("0")).toBe("cloud");
    expect(migrateLocalOnly(null)).toBe("cloud");
    expect(migrateLocalOnly("garbage")).toBe("cloud");
  });
});

const lan = { host: "192.168.1.5", port: 4000, tls: true };
const s = (o: Partial<NearbySighting> & Pick<NearbySighting, "code" | "transport">): NearbySighting => ({
  seenMs: 1000,
  ...o,
});

describe("mergeNearby", () => {
  test("one room heard over Bluetooth and LAN is one entry with both transports", () => {
    const rooms = mergeNearby(
      [s({ code: "ABCD", transport: "bluetooth", rssi: -60 }), s({ code: "ABCD", transport: "lan", lan, name: "Kitchen" })],
      { nowMs: 1500 },
    );
    expect(rooms).toHaveLength(1);
    expect(rooms[0]).toMatchObject({ code: "ABCD", name: "Kitchen", lan, rssi: -60 });
    expect(rooms[0]!.transports.sort()).toEqual(["bluetooth", "lan"]);
  });

  test("drops sightings older than the stale window", () => {
    const rooms = mergeNearby([s({ code: "ABCD", transport: "lan", lan, seenMs: 0 })], { nowMs: 20_000, staleMs: 10_000 });
    expect(rooms).toEqual([]);
  });

  test("a transport that went stale is removed but the room stays on its fresh one", () => {
    const rooms = mergeNearby(
      [s({ code: "ABCD", transport: "lan", lan, seenMs: 0 }), s({ code: "ABCD", transport: "bluetooth", rssi: -50, seenMs: 19_000 })],
      { nowMs: 20_000, staleMs: 10_000 },
    );
    expect(rooms[0]!.transports).toEqual(["bluetooth"]);
    expect(rooms[0]!.lan).toBeUndefined();
  });

  test("keeps the strongest signal, the latest sighting time and the first non-empty name", () => {
    const rooms = mergeNearby(
      [
        s({ code: "ABCD", transport: "bluetooth", rssi: -80, seenMs: 100 }),
        s({ code: "ABCD", transport: "bluetooth", rssi: -55, seenMs: 900 }),
        s({ code: "ABCD", transport: "lan", lan, name: "", seenMs: 500 }),
        s({ code: "ABCD", transport: "lan", lan, name: "Den", seenMs: 600 }),
      ],
      { nowMs: 1000 },
    );
    expect(rooms[0]).toMatchObject({ rssi: -55, lastSeenMs: 900, name: "Den" });
  });

  test("orders by signal strength then code, and rooms without a signal go last", () => {
    const rooms = mergeNearby(
      [
        s({ code: "BBBB", transport: "lan", lan }),
        s({ code: "CCCC", transport: "bluetooth", rssi: -70 }),
        s({ code: "AAAA", transport: "bluetooth", rssi: -40 }),
      ],
      { nowMs: 1000 },
    );
    expect(rooms.map((r) => r.code)).toEqual(["AAAA", "CCCC", "BBBB"]);
  });

  test("ignores sightings with an invalid code", () => {
    expect(mergeNearby([s({ code: "ab", transport: "lan", lan })], { nowMs: 1000 })).toEqual([]);
  });
});

describe("bestTransport", () => {
  const room = (transports: ("lan" | "bluetooth" | "cloud")[]) => ({
    code: "ABCD",
    transports,
    lastSeenMs: 0,
  });

  test("prefers LAN, then Bluetooth, then Cloud", () => {
    expect(bestTransport(room(["cloud", "bluetooth", "lan"]), { internet: true })).toBe("lan");
    expect(bestTransport(room(["cloud", "bluetooth"]), { internet: true })).toBe("bluetooth");
    expect(bestTransport(room(["cloud"]), { internet: true })).toBe("cloud");
  });

  test("never picks Cloud when internet is off", () => {
    expect(bestTransport(room(["cloud"]), { internet: false })).toBeNull();
    expect(bestTransport(room(["cloud", "bluetooth"]), { internet: false })).toBe("bluetooth");
  });

  test("honours a preferred transport only when the room offers it", () => {
    expect(bestTransport(room(["lan", "bluetooth"]), { internet: true, preferred: "bluetooth" })).toBe("bluetooth");
    expect(bestTransport(room(["lan"]), { internet: true, preferred: "bluetooth" })).toBe("lan");
  });
});
