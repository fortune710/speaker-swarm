import type { NearbyRoom } from "@swarm/core/connection";
import { useEffect, useMemo, useState } from "react";
import { buildDesktopNearby, parseNearbyPayload, type BleSightingInfo, type LanRoomHeard } from "../lib/nearbyRooms";
import { nearbyLanRooms, nearbyScanStart, nearbyScanStop, onNearbyChanged } from "../lib/tauriBridge";

/**
 * Nearby rooms for the desktop app: mDNS (Wi-Fi) plus Bluetooth adverts, merged into one list.
 * Off in a plain browser. A missing Bluetooth backend leaves just the Wi-Fi rooms.
 */
export function useDesktopNearby(enabled: boolean, internet: boolean): NearbyRoom[] {
  const [ble, setBle] = useState<BleSightingInfo[]>([]);
  const [lan, setLan] = useState<LanRoomHeard[]>([]);
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    if (!enabled) return;
    let off: (() => void) | undefined;
    let cancelled = false;
    const apply = (p: unknown) => {
      const parsed = parseNearbyPayload(p);
      setBle(parsed.ble);
      setLan(parsed.lan);
      setNow(Date.now());
    };
    void onNearbyChanged(apply).then((u) => (cancelled ? u() : (off = u)));
    void nearbyScanStart().catch(() => undefined); // no Bluetooth backend: Wi-Fi rooms only
    const poll = () =>
      void nearbyLanRooms()
        .then((rooms) => {
          setLan(rooms.map((r) => ({ ...r })));
          setNow(Date.now());
        })
        .catch(() => undefined);
    poll();
    const timer = setInterval(poll, 3000);
    return () => {
      cancelled = true;
      clearInterval(timer);
      off?.();
      void nearbyScanStop().catch(() => undefined);
    };
  }, [enabled]);

  return useMemo(() => (enabled ? buildDesktopNearby({ ble, lan, nowMs: now, internet }) : []), [enabled, ble, lan, now, internet]);
}
