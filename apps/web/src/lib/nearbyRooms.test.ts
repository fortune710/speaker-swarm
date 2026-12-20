import { describe, expect, test } from "bun:test";
import { buildDesktopNearby, joinPlan, type BleSightingInfo } from "./nearbyRooms";

const lan = { name: "Kitchen", code: "ABCD", host: "192.168.1.5", port: 4000, tls: true };
const ble = (o: Partial<BleSightingInfo> = {}): BleSightingInfo => ({ code: "ABCD", mode: "bluetooth", rssi: -60, ...o });

describe("buildDesktopNearby", () => {
  test("one room over LAN and Bluetooth is one row with both routes", () => {
    const rooms = buildDesktopNearby({ ble: [ble()], lan: [lan], nowMs: 1000, internet: true });
    expect(rooms).toHaveLength(1);
    expect(rooms[0]!.transports.slice().sort()).toEqual(["bluetooth", "lan"]);
    expect(rooms[0]!.name).toBe("Kitchen");
  });

  test("a cloud-mode Bluetooth advert means the room is reachable over the internet", () => {
    const rooms = buildDesktopNearby({ ble: [ble({ mode: "cloud" })], lan: [], nowMs: 1000, internet: true });
    expect(rooms[0]!.transports).toEqual(["cloud"]);
  });

  test("with internet off, cloud-only rooms disappear", () => {
    expect(buildDesktopNearby({ ble: [ble({ mode: "cloud" })], lan: [], nowMs: 1000, internet: false })).toEqual([]);
  });

  test("LAN rooms still list when Bluetooth found nothing", () => {
    expect(buildDesktopNearby({ ble: [], lan: [lan], nowMs: 1000, internet: true }).map((r) => r.code)).toEqual(["ABCD"]);
  });
});

describe("joinPlan", () => {
  const room = (transports: ("lan" | "bluetooth" | "cloud")[]) => ({
    code: "ABCD",
    transports,
    lastSeenMs: 0,
    lan: { host: "192.168.1.5", port: 4000, tls: true },
  });

  test("cloud: join by code through the normal signaling server", () => {
    expect(joinPlan(room(["cloud"]), { internet: true, lanJoin: true, bluetoothJoin: true })).toEqual({ route: "cloud", code: "ABCD" });
  });

  test("lan: join through the pinned bridge to the room's host and port", () => {
    expect(joinPlan(room(["lan", "cloud"]), { internet: true, lanJoin: true, bluetoothJoin: false })).toEqual({
      route: "lan",
      code: "ABCD",
      host: "192.168.1.5",
      port: 4000,
      tls: true,
    });
  });

  test("a route this build cannot join is skipped; nothing joinable gives null", () => {
    expect(joinPlan(room(["lan", "cloud"]), { internet: true, lanJoin: false, bluetoothJoin: false })).toEqual({ route: "cloud", code: "ABCD" });
    expect(joinPlan(room(["lan"]), { internet: true, lanJoin: false, bluetoothJoin: false })).toBeNull();
    expect(joinPlan(room(["bluetooth"]), { internet: true, lanJoin: true, bluetoothJoin: false })).toBeNull();
  });
});

import { parseNearbyPayload } from "./nearbyRooms";

describe("parseNearbyPayload", () => {
  test("reads the backend's nearby://changed body", () => {
    const out = parseNearbyPayload({
      lan: [{ name: "Kitchen", code: "ABCD", host: "192.168.1.5", port: 4000 }],
      bluetooth: [{ code: "WXYZ", mode: "bluetooth", rssi: -61 }],
    });
    expect(out.lan).toHaveLength(1);
    expect(out.ble).toEqual([{ code: "WXYZ", mode: "bluetooth", rssi: -61 }]);
  });

  test("drops malformed entries and tolerates a missing or odd payload", () => {
    expect(parseNearbyPayload(null)).toEqual({ ble: [], lan: [] });
    const out = parseNearbyPayload({ lan: [{ code: 5 }, null], bluetooth: [{ code: "ABCD", mode: "weird", rssi: 1 }, { code: "ABCD" }] });
    expect(out).toEqual({ ble: [], lan: [] });
  });
});
