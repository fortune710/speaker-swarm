import { useEffect } from "react";
import type { SignalingClient } from "../signaling/SignalingClient";

/**
 * Detects visibility / battery changes and reports node.health (DEF-206).
 * Offline is inferred by the server from heartbeats; clients report degraded
 * when backgrounded and low_battery when Battery Status API is available.
 */
export function useNodeHealth(client: SignalingClient, enabled: boolean): void {
  useEffect(() => {
    if (!enabled) return;

    const send = (
      status: "ok" | "degraded" | "offline" | "low_battery",
      batteryLevel?: number,
    ) => {
      try {
        client.send({
          type: "node.health",
          status,
          batteryLevel,
          visibility: document.visibilityState === "visible" ? "visible" : "hidden",
        });
      } catch {
        // not joined yet
      }
    };

    const onVis = () => {
      send(document.visibilityState === "visible" ? "ok" : "degraded");
    };
    document.addEventListener("visibilitychange", onVis);

    let battery: {
      level: number;
      addEventListener: (t: string, fn: () => void) => void;
      removeEventListener: (t: string, fn: () => void) => void;
    } | null = null;

    const onBattery = () => {
      if (!battery) return;
      if (battery.level <= 0.15) send("low_battery", battery.level);
      else send("ok", battery.level);
    };

    const nav = navigator as Navigator & {
      getBattery?: () => Promise<{
        level: number;
        addEventListener: (t: string, fn: () => void) => void;
        removeEventListener: (t: string, fn: () => void) => void;
      }>;
    };
    void nav.getBattery?.().then((b) => {
      battery = b;
      onBattery();
      b.addEventListener("levelchange", onBattery);
    });

    return () => {
      document.removeEventListener("visibilitychange", onVis);
      battery?.removeEventListener("levelchange", onBattery);
    };
  }, [client, enabled]);
}
