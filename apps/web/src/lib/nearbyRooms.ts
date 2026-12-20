import {
  bestTransport,
  mergeNearby,
  type LanEndpoint,
  type NearbyRoom,
  type NearbySighting,
} from "@swarm/core/connection";

/** One Bluetooth advert the desktop heard: the mode comes from the advert's UUID prefix. */
export interface BleSightingInfo {
  code: string;
  mode: "cloud" | "bluetooth";
  rssi: number;
}

export interface LanRoomHeard {
  name: string;
  code: string;
  host: string;
  port: number;
  tls?: boolean;
}

/** One list of nearby rooms from mDNS (LAN) and Bluetooth adverts, as on the phone. */
export function buildDesktopNearby(a: {
  ble: readonly BleSightingInfo[];
  lan: readonly LanRoomHeard[];
  nowMs: number;
  internet: boolean;
}): NearbyRoom[] {
  const sightings: NearbySighting[] = [];
  for (const r of a.ble) {
    sightings.push({ code: r.code, transport: r.mode === "bluetooth" ? "bluetooth" : "cloud", rssi: r.rssi, seenMs: a.nowMs });
  }
  for (const r of a.lan) {
    sightings.push({
      code: r.code,
      transport: "lan",
      name: r.name || undefined,
      lan: { host: r.host, port: r.port, tls: r.tls ?? true },
      seenMs: a.nowMs, // the backend drops rooms it stopped hearing
    });
  }
  const usable = a.internet ? sightings : sightings.filter((s) => s.transport !== "cloud");
  return mergeNearby(usable, { nowMs: a.nowMs });
}

export type JoinPlan =
  | { route: "cloud"; code: string }
  | ({ route: "lan"; code: string } & LanEndpoint)
  | { route: "bluetooth"; code: string };

/** How to join a nearby room with what this build can do, or null when nothing works. */
export function joinPlan(
  room: Pick<NearbyRoom, "code" | "transports" | "lan">,
  o: { internet: boolean; lanJoin: boolean; bluetoothJoin: boolean },
): JoinPlan | null {
  const transports = room.transports.filter((t) => (t === "lan" ? o.lanJoin && !!room.lan : t === "bluetooth" ? o.bluetoothJoin : true));
  const route = bestTransport({ transports }, { internet: o.internet });
  if (route === "lan" && room.lan) return { route, code: room.code, ...room.lan };
  if (route === "cloud" || route === "bluetooth") return { route, code: room.code };
  return null;
}
