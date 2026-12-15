import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { SignalingClient } from "../signaling/SignalingClient";
import { freshOffsets } from "../lib/endpointCalibration";
import { OutputSession } from "../lib/outputSession";
import { setOwnedEndpoints } from "../lib/ownedEndpoints";
import { nativeMix } from "../lib/nativeMixSingleton";
import {
  listOutputEndpoints,
  onOutputEndpointEvent,
  setOutputOffset,
  startOutputs,
  stopOutputs,
  type OutputEndpoint,
} from "../lib/tauriBridge";

const REFRESH_MS = 3000;
const DEFAULT_PLAYOUT_MS = 250;

const messageOf = (e: unknown): string => (e instanceof Error ? e.message : String(e));

/**
 * State for the desktop Bluetooth speakers panel. Does nothing unless `enabled`.
 * Call it from a component that stays mounted (it owns the open speaker streams).
 */
export function useBluetoothSpeakers(
  enabled: boolean,
  client?: SignalingClient,
  playoutDelayMs: number = DEFAULT_PLAYOUT_MS,
) {
  const [endpoints, setEndpoints] = useState<OutputEndpoint[]>([]);
  const [selected, setSelected] = useState<string[]>([]);
  const [offsets, setOffsets] = useState<Record<string, number>>({});
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const endpointsRef = useRef(endpoints);
  endpointsRef.current = endpoints;
  const offsetsRef = useRef(offsets);
  offsetsRef.current = offsets;
  const seenStamps = useRef<Record<string, number | undefined>>({});

  const session = useMemo(
    () =>
      new OutputSession({
        start: (ids, ms) => startOutputs(ids, ms),
        stop: () => stopOutputs(),
        setOffset: (id, ms) => setOutputOffset(id, ms),
        announce: (ids) => {
          if (!client) return;
          for (const id of ids) {
            const name = endpointsRef.current.find((e) => e.id === id)?.name ?? id;
            client.send({ type: "endpoint.add", endpointId: id, displayName: name, speakerType: "bluetooth_speaker" });
          }
        },
        withdraw: (ids) => {
          if (!client) return;
          for (const id of ids) client.send({ type: "endpoint.remove", endpointId: id });
        },
        setOwned: (ids) => {
          setOwnedEndpoints(ids);
          // New speakers should immediately take on the room's mute / level / surround state.
          nativeMix.refresh();
        },
      }),
    [client],
  );

  // The owner going away (or the room connection being replaced) closes the streams.
  useEffect(() => () => session.dispose(), [session]);

  // Measured delays come back from the room as latency.state. A delay counts as applied, and its
  // measurement as used, only once the desktop app accepted it.
  useEffect(() => {
    if (!enabled || !client) return;
    const offMsg = client.onMessage((m) => {
      if (m.type !== "latency.state" || !session.running) return;
      const { offsets: next, seen } = freshOffsets(m.nodes, session.playing, seenStamps.current);
      for (const [id, ms] of Object.entries(next)) {
        session
          .setOffset(id, ms)
          .then(() => {
            seenStamps.current = { ...seenStamps.current, [id]: seen[id] };
            setOffsets((o) => ({ ...o, [id]: ms }));
            setError(null);
          })
          .catch((e) => setError(`Couldn't apply the measured delay: ${messageOf(e)}`));
      }
    });
    // After a reconnect the room may have forgotten our speakers: announce them again.
    const offConn = client.onConnection((up) => {
      if (up) session.reannounce();
    });
    return () => {
      offMsg();
      offConn();
    };
  }, [enabled, client, session]);

  // A new room playout delay restarts the speakers so they follow the same schedule.
  const lastPlayout = useRef(playoutDelayMs);
  useEffect(() => {
    if (lastPlayout.current === playoutDelayMs) return;
    lastPlayout.current = playoutDelayMs;
    session
      .setPlayout(playoutDelayMs, offsetsRef.current)
      .catch((e) => setError(`Couldn't follow the new playout delay: ${messageOf(e)}`));
  }, [playoutDelayMs, session]);

  const refresh = useCallback(async () => {
    try {
      setEndpoints(await listOutputEndpoints());
    } catch (e) {
      setError(messageOf(e));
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
    };
  }, [enabled, refresh]);

  const toggle = useCallback((id: string) => {
    setSelected((s) => (s.includes(id) ? s.filter((x) => x !== id) : [...s, id]));
  }, []);

  const start = useCallback(async () => {
    setError(null);
    try {
      await session.start(selected, offsetsRef.current, playoutDelayMs);
      setRunning(session.running);
    } catch (e) {
      setRunning(false);
      setError(messageOf(e));
    }
  }, [session, selected, playoutDelayMs]);

  const stop = useCallback(async () => {
    try {
      await session.stop();
    } finally {
      seenStamps.current = {};
      setRunning(false);
    }
  }, [session]);

  // Only a delay the app accepted is shown; a refused nudge leaves the old value and says why.
  const setOffset = useCallback(
    async (id: string, ms: number) => {
      if (!session.running) {
        setOffsets((o) => ({ ...o, [id]: ms }));
        return;
      }
      try {
        await session.setOffset(id, ms);
        setOffsets((o) => ({ ...o, [id]: ms }));
        setError(null);
      } catch (e) {
        setError(messageOf(e));
      }
    },
    [session],
  );

  return { endpoints, selected, offsets, running, error, toggle, start, stop, setOffset };
}
