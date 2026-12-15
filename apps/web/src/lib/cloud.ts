import { isTauriRuntime, type TauriGlobalLike } from "./tauri";

export interface CloudBase {
  /** `https://swarm.example.com`: where `/rooms/...` lives and what invite links point at. */
  httpOrigin: string;
  /** `wss://swarm.example.com/ws`: the cloud signaling endpoint. */
  wsUrl: string;
}

// Same shape the deploy workflow accepts for SITE_ADDRESS: a bare hostname.
const BARE_HOST = /^[A-Za-z0-9]([A-Za-z0-9.-]*[A-Za-z0-9])?$/;

/**
 * Where the cloud server is. In a browser the page itself came from that
 * server, so its own origin is right. A packaged desktop app is served by
 * Tauri (`tauri://localhost`, `http://tauri.localhost` on Windows), which has
 * no `/ws`, so it needs the public host baked in at build time (SITE_ADDRESS,
 * passed to the build as VITE_SITE_ADDRESS). Without it (tauri dev) the dev
 * server's proxy answers, so the page origin still works.
 */
export function resolveCloudBase(a: {
  isTauri: boolean;
  siteAddress?: string;
  location: { protocol: string; host: string };
}): CloudBase {
  if (a.isTauri && a.siteAddress !== undefined) {
    const host = a.siteAddress.trim();
    if (!BARE_HOST.test(host)) {
      throw new Error(`SITE_ADDRESS must be a bare hostname, got "${a.siteAddress}"`);
    }
    return { httpOrigin: `https://${host}`, wsUrl: `wss://${host}/ws` };
  }
  const secure = a.location.protocol === "https:";
  return {
    httpOrigin: `${secure ? "https:" : "http:"}//${a.location.host}`,
    wsUrl: `${secure ? "wss:" : "ws:"}//${a.location.host}/ws`,
  };
}

/** The cloud base for the running app, from the build-time host and the runtime. */
export function cloudBase(loc: { protocol: string; host: string } = location): CloudBase {
  const site = (import.meta as { env?: Record<string, string | undefined> }).env?.VITE_SITE_ADDRESS;
  return resolveCloudBase({
    isTauri: isTauriRuntime(globalThis as TauriGlobalLike),
    siteAddress: site === "" ? undefined : site,
    location: loc,
  });
}
