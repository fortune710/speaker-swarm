import { useEffect, useState } from "react";

import type { HostSession, HostState } from "./HostSession";

const IDLE: HostState = { source: null, live: false, playing: false, playoutDelayMs: 250, level: 0 };

export function useHostState(host: HostSession | null): HostState {
  const [state, setState] = useState<HostState>(host?.getState() ?? IDLE);
  useEffect(() => {
    if (!host) {
      setState(IDLE);
      return;
    }
    return host.subscribe(setState);
  }, [host]);
  return state;
}
