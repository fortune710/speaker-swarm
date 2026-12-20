/// <reference types="bun" />
import { describe, expect, test } from "bun:test";

import type { LanRoom } from "../lan/lan";
import type { NearbyRoom as BleRoom } from "./NearbyRooms";
import { buildNearby, canJoinNearby } from "./unified";

const lan = (o: Partial<LanRoom> = {}): LanRoom => ({
  code: "ABCD",
  name: "Kitchen",
  tls: true,
  fingerprint: undefined,
  host: "192.168.1.5",
  port: 4000,
  ...o,
});
const ble = (o: Partial<BleRoom> = {}): BleRoom => ({ code: "ABCD", rssi: -60, lastSeenMs: 1000, mode: "cloud", ...o });

describe("buildNearby", () => {
  test("a room heard over the LAN and over Bluetooth is one row with both badges", () => {
    const rooms = buildNearby({ ble: [ble({ mode: "bluetooth" })], lan: [lan()], nowMs: 1500, internet: true });
    expect(rooms).toHaveLength(1);
    expect(rooms[0]!.transports.slice().sort()).toEqual(["bluetooth", "lan"]);
    expect(rooms[0]!.name).toBe("Kitchen");
    expect(rooms[0]!.lan).toMatchObject({ host: "192.168.1.5", port: 4000, tls: true });
  });

  test("a cloud-mode Bluetooth advert means: reachable over the internet", () => {
    const rooms = buildNearby({ ble: [ble({ mode: "cloud" })], lan: [], nowMs: 1500, internet: true });
    expect(rooms[0]!.transports).toEqual(["cloud"]);
  });

  test("with internet off, cloud-only rooms are hidden", () => {
    const rooms = buildNearby({ ble: [ble({ mode: "cloud" })], lan: [], nowMs: 1500, internet: false });
    expect(rooms).toEqual([]);
  });

  test("with internet off, a room that is also on the LAN stays but loses the cloud route", () => {
    const rooms = buildNearby({ ble: [ble({ mode: "cloud" })], lan: [lan()], nowMs: 1500, internet: false });
    expect(rooms[0]!.transports).toEqual(["lan"]);
  });

  test("LAN rooms show even when Bluetooth is unavailable (no BLE rooms at all)", () => {
    const rooms = buildNearby({ ble: [], lan: [lan({ code: "WXYZ" })], nowMs: 1500, internet: true });
    expect(rooms.map((r) => r.code)).toEqual(["WXYZ"]);
  });
});

describe("canJoinNearby", () => {
  const plainLan = { host: "192.168.1.5", port: 8443, tls: false };
  const room = (transports: ("lan" | "bluetooth" | "cloud")[], lanEp: typeof plainLan | { host: string; port: number; tls: boolean; fingerprint?: string } = plainLan) => ({
    code: "ABCD",
    transports,
    lan: transports.includes("lan") ? lanEp : undefined,
    lastSeenMs: 0,
  });

  test("picks the best route the app can actually use", () => {
    expect(canJoinNearby(room(["lan", "bluetooth"]), { internet: true, bluetoothLink: false })).toBe("lan");
    expect(canJoinNearby(room(["bluetooth", "cloud"]), { internet: true, bluetoothLink: true })).toBe("bluetooth");
  });

  test("while the Bluetooth link is not available, a Bluetooth-only room cannot be joined", () => {
    expect(canJoinNearby(room(["bluetooth"]), { internet: true, bluetoothLink: false })).toBeNull();
  });

  test("a Bluetooth room that is also cloud falls back to cloud without the link", () => {
    expect(canJoinNearby(room(["bluetooth", "cloud"]), { internet: true, bluetoothLink: false })).toBe("cloud");
  });

  // The desktop relay is TLS with a self-signed certificate. An iPhone cannot pin it, and the
  // desktop does not advertise a fingerprint, so picking LAN for such a room always failed,
  // even when the same room was right there over Bluetooth.
  const desktopRelay = { host: "192.168.1.5", port: 60153, tls: true };

  test("a TLS relay without a fingerprint is not joinable over LAN, so Bluetooth wins", () => {
    expect(canJoinNearby(room(["lan", "bluetooth"], desktopRelay), { internet: false, bluetoothLink: true })).toBe("bluetooth");
    expect(canJoinNearby(room(["lan"], desktopRelay), { internet: false, bluetoothLink: true, lanPinning: true })).toBeNull();
  });

  test("a fingerprinted TLS relay needs a build that can pin certificates", () => {
    const pinned = { ...desktopRelay, fingerprint: "ab".repeat(32) };
    expect(canJoinNearby(room(["lan", "bluetooth"], pinned), { internet: false, bluetoothLink: true, lanPinning: false })).toBe("bluetooth");
    expect(canJoinNearby(room(["lan", "bluetooth"], pinned), { internet: false, bluetoothLink: true, lanPinning: true })).toBe("lan");
  });

  test("a plain (ws://) relay stays joinable over LAN without pinning", () => {
    expect(canJoinNearby(room(["lan", "bluetooth"]), { internet: false, bluetoothLink: true, lanPinning: false })).toBe("lan");
  });
});
