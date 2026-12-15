import { useCallback, useEffect, useRef, useState } from "react";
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
export function useBluetoothSpeakers(enabled: boolean) {
  const [endpoints, setEndpoints] = useState<OutputEndpoint[]>([]);
  const [selected, setSelected] = useState<string[]>([]);
  const [offsets, setOffsets] = useState<Record<string, number>>({});
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const runningRef = useRef(false);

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
      if (runningRef.current) void stopOutputs();
    };
  }, [enabled, refresh]);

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
      setRunning(true);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }, [selected, offsets]);

  const stop = useCallback(async () => {
    await stopOutputs();
    runningRef.current = false;
    setRunning(false);
  }, []);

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
