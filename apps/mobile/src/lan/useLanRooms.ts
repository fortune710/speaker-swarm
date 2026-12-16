import { useEffect, useMemo, useState } from "react";

import { nativeLan } from "../../modules/swarm-audio";
import { realTimers } from "../playback/timers";
import { LanRooms, type LanRoom } from "./lan";

/** Rooms hosted on this Wi-Fi, found over mDNS while the Join screen is mounted. */
export function useLanRooms(localOnly: boolean): LanRoom[] {
  const store = useMemo(() => new LanRooms({ timers: realTimers, now: Date.now, localOnly }), [localOnly]);
  const [rooms, setRooms] = useState<LanRoom[]>([]);

  useEffect(() => {
    if (!nativeLan) return;
    const offFound = nativeLan.onFound((a) => store.found(a));
    const offLost = nativeLan.onLost((a) => store.lost(a.fullname));
    const offStore = store.subscribe(() => setRooms(store.list()));
    store.start();
    nativeLan.browseStart();
    return () => {
      nativeLan?.browseStop();
      offFound();
      offLost();
      offStore();
      store.stop();
    };
  }, [store]);

  return rooms;
}
