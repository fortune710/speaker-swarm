import { useCallback, useEffect, useRef, useState } from "react";
import type { SignalingClient } from "../signaling/SignalingClient";
import { freshOffsets } from "../lib/endpointCalibration";
import { setOwnedEndpoints } from "../lib/ownedEndpoints";
import {
  listOutputEndpoints,
  onOutputEndpointEvent,
  setOutputOffset,
  startOutputs,
  stopOutputs,
  type OutputEndpoint,
} from "../lib/tauriBridge";

const REFRESH_MS = 3000;

/** State for the desktop Bluetooth speakers panel. Does nothing unless `enabled`. */
export function useBluetoothSpeakers(enabled: boolean, client?: SignalingClient) {
  const [endpoints, setEndpoints] = useState<OutputEndpoint[]>([]);
  const [selected, setSelected] = useState<string[]>([]);
  const [offsets, setOffsets] = useState<Record<string, number>>({});
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const runningRef = useRef(false);
  const playingIds = useRef<string[]>([]);
  const seenStamps = useRef<Record<string, number | undefined>>({});

  /** Tell the room about the speakers we play to, so they appear on the map and can be calibrated. */
  const announce = useCallback(
    (ids: string[]) => {
      if (!client) return;
      for (const id of ids) {
        const name = endpointsRef.current.find((e) => e.id === id)?.name ?? id;
        client.send({ type: "endpoint.add", endpointId: id, displayName: name, speakerType: "bluetooth_speaker" });
      }
    },
    [client],
  );
  const withdraw = useCallback(
    (ids: string[]) => {
      if (!client) return;
      for (const id of ids) client.send({ type: "endpoint.remove", endpointId: id });
    },
    [client],
  );

  // Measured delays come back from the room as latency.state; apply them to the speakers.
  useEffect(() => {
    if (!enabled || !client) return;
    const offMsg = client.onMessage((m) => {
      if (m.type !== "latency.state" || playingIds.current.length === 0) return;
      const { offsets: next, seen } = freshOffsets(m.nodes, playingIds.current, seenStamps.current);
      seenStamps.current = seen;
      if (Object.keys(next).length === 0) return;
      setOffsets((o) => ({ ...o, ...next }));
      for (const [id, ms] of Object.entries(next)) void setOutputOffset(id, ms).catch(() => undefined);
    });
    // After a reconnect the room may have forgotten our speakers: announce them again.
    const offConn = client.onConnection((up) => {
      if (up && runningRef.current) announce(playingIds.current);
    });
    return () => {
      offMsg();
      offConn();
    };
  }, [enabled, client, announce]);

  const refresh = useCallback(async () => {
    try {
      setEndpoints(await listOutputEndpoints());
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }, []);

  useEffect(() => {
    if (!enabled) return;
    void refresh();
    const t = setInterval(() => void refresh(), REFRESH_MS);
    let off: (() => void) | undefined;
    let cancelled = false;
    void onOutputEndpointEvent((ev) => {
      const name = (id: string) => endpointsRef.current.find((e) => e.id === id)?.name ?? id;
      if (ev.kind === "lost") setError(`${name(ev.id)} disconnected`);
      else if (ev.kind === "failed") setError(`${name(ev.id)} stopped: ${ev.reason}`);
      else setError(null); // back
      if (ev.kind !== "back") setSelected((s) => s.filter((x) => x !== ev.id));
    }).then((u) => (cancelled ? u() : (off = u)));
    return () => {
      cancelled = true;
      clearInterval(t);
      off?.();
      if (runningRef.current) {
        void stopOutputs();
        withdraw(playingIds.current);
        setOwnedEndpoints([]);
      }
    };
  }, [enabled, refresh, withdraw]);

  const endpointsRef = useRef(endpoints);
  endpointsRef.current = endpoints;

  const toggle = useCallback((id: string) => {
    setSelected((s) => (s.includes(id) ? s.filter((x) => x !== id) : [...s, id]));
  }, []);

  const start = useCallback(async () => {
    setError(null);
    try {
      await startOutputs(selected);
      for (const id of selected) await setOutputOffset(id, offsets[id] ?? 0);
      runningRef.current = true;
      playingIds.current = [...selected];
      setOwnedEndpoints(selected);
      announce(selected);
      setRunning(true);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }, [selected, offsets, announce]);

  const stop = useCallback(async () => {
    await stopOutputs();
    runningRef.current = false;
    withdraw(playingIds.current);
    playingIds.current = [];
    seenStamps.current = {};
    setOwnedEndpoints([]);
    setRunning(false);
  }, [withdraw]);

  const setOffset = useCallback(
    async (id: string, ms: number) => {
      setOffsets((o) => ({ ...o, [id]: ms }));
      if (!runningRef.current) return;
      try {
        await setOutputOffset(id, ms);
      } catch (e) {
        setError(e instanceof Error ? e.message : String(e));
      }
    },
    [],
  );

  return { endpoints, selected, offsets, running, error, toggle, start, stop, setOffset };
}
