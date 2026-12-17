import { useEffect, useMemo, useState } from "react";
import { AppState } from "react-native";

import { realTimers } from "../playback/timers";
import { createBleRadio } from "./createBleRadio";
import { NearbyRooms, type NearbySnapshot } from "./NearbyRooms";

const UNSUPPORTED: NearbySnapshot = { status: "unavailable", reason: "unsupported", rooms: [] };

/** Nearby Swarm rooms heard over Bluetooth LE while the Join screen is mounted. */
export function useNearbyRooms(): NearbySnapshot {
  const store = useMemo(() => {
    const radio = createBleRadio();
    return radio ? new NearbyRooms({ radio, timers: realTimers, now: Date.now }) : null;
  }, []);
  const [snapshot, setSnapshot] = useState<NearbySnapshot>(store?.getSnapshot() ?? UNSUPPORTED);

  useEffect(() => {
    if (!store) return;
    const off = store.subscribe(setSnapshot);
    void store.start();
    const app = AppState.addEventListener("change", (s) => store.setForeground(s === "active"));
    return () => {
      app.remove();
      off();
      store.stop();
    };
  }, [store]);

  return snapshot;
}
