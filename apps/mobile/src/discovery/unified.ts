import {
  bestTransport,
  mergeNearby,
  type NearbyRoom,
  type NearbySighting,
  type NearbyTransport,
} from "@swarm/core/connection";

import type { LanRoom } from "../lan/lan";
import type { NearbyRoom as BleRoom } from "./NearbyRooms";

/**
 * One list of nearby rooms from every source: mDNS on the Wi-Fi (LAN) and Bluetooth LE adverts.
 * A Bluetooth advert of a cloud room means "reachable over the internet"; one of a Bluetooth-link
 * room means "join over the Bluetooth data link". With internet off, the cloud route is removed.
 */
export function buildNearby(a: { ble: readonly BleRoom[]; lan: readonly LanRoom[]; nowMs: number; internet: boolean }): NearbyRoom[] {
  const sightings: NearbySighting[] = [];
  for (const r of a.ble) {
    sightings.push({
      code: r.code,
      transport: r.mode === "bluetooth" ? "bluetooth" : "cloud",
      rssi: r.rssi,
      seenMs: r.lastSeenMs,
    });
  }
  for (const r of a.lan) {
    sightings.push({
      code: r.code,
      transport: "lan",
      name: r.name || undefined,
      lan: { host: r.host, port: r.port, tls: r.tls, fingerprint: r.fingerprint },
      seenMs: a.nowMs, // the LAN store already prunes stale rooms
    });
  }
  const usable = a.internet ? sightings : sightings.filter((s) => s.transport !== "cloud");
  return mergeNearby(usable, { nowMs: a.nowMs });
}

/**
 * The route this build can join a room with, or null (for example a Bluetooth-only room before the link ships).
 * A LAN route to a TLS relay needs its certificate fingerprint and a build that can pin it
 * (`lanPinning`); without both the join would always fail, so another route is used instead.
 */
export function canJoinNearby(
  room: Pick<NearbyRoom, "transports" | "lan">,
  o: { internet: boolean; bluetoothLink: boolean; lanPinning?: boolean; preferred?: NearbyTransport },
): NearbyTransport | null {
  const lanUsable = !room.lan || !room.lan.tls || (!!room.lan.fingerprint && !!o.lanPinning);
  const transports = room.transports.filter(
    (t) => (t !== "bluetooth" || o.bluetoothLink) && (t !== "lan" || lanUsable),
  );
  return bestTransport({ transports }, { internet: o.internet, preferred: o.preferred });
}
