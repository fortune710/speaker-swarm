import { useEffect, useMemo, useState } from "react";

import { getOutputLatencyMs, getRouteInfo, onSwarmAudio } from "../../modules/swarm-audio";
import { RouteStore, type RouteSnapshot } from "./routeStore";

export interface AudioRouteState extends RouteSnapshot {
  /** Name of a Bluetooth speaker that just disappeared, until the user dismisses the notice. */
  lostBluetooth: string | null;
  dismissRecalibration: () => void;
  acceptRecalibration: () => boolean;
  dismissLost: () => void;
}

/** Live audio route for the Room screen; owns one `RouteStore` for as long as it is mounted. */
export function useAudioRoute(): AudioRouteState {
  const [lostBluetooth, setLost] = useState<string | null>(null);
  const store = useMemo(
    () =>
      new RouteStore({
        source: {
          getRouteInfo,
          getOutputLatencyMs,
          onRouteChanged: (l) => onSwarmAudio("routeChanged", l),
        },
        onBluetoothLost: setLost,
      }),
    [],
  );
  const [snapshot, setSnapshot] = useState<RouteSnapshot>(store.getSnapshot());

  useEffect(() => {
    const off = store.subscribe(setSnapshot);
    store.start();
    setSnapshot(store.getSnapshot());
    return () => {
      off();
      store.stop();
    };
  }, [store]);

  return {
    ...snapshot,
    lostBluetooth,
    dismissRecalibration: () => store.dismissRecalibration(),
    acceptRecalibration: () => store.acceptRecalibration(),
    dismissLost: () => setLost(null),
  };
}
