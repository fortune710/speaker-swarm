import { useEffect, useState } from "react";

import type { HostSession } from "./HostSession";

/** The playing file's position in ms, refreshed twice a second while it plays. */
export function useHostPosition(host: HostSession | null, playing: boolean): number {
  const [position, setPosition] = useState(0);
  useEffect(() => {
    if (!host) {
      setPosition(0);
      return;
    }
    setPosition(host.position());
    if (!playing) return;
    const id = setInterval(() => setPosition(host.position()), 500);
    return () => clearInterval(id);
  }, [host, playing]);
  return position;
}
