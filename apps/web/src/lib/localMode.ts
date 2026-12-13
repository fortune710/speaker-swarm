import { isDesktopOS, type OS } from "./platform";

/** Local (LAN) hosting exists only in the desktop app, never on web or mobile. */
export function canUseLocalMode(a: { isTauri: boolean; os: OS }): boolean {
  return a.isTauri && isDesktopOS(a.os);
}

function requireRelay(relayOrigin: string | undefined): string {
  if (!relayOrigin) {
    throw new Error("Local network relay is not running");
  }
  return relayOrigin;
}

/**
 * WebSocket URL for signaling. In local mode this is always the LAN relay and
 * never falls back to the cloud host: local-only must make no internet calls.
 */
export function resolveSignalingUrl(a: {
  localMode: boolean;
  relayOrigin?: string;
  location: { protocol: string; host: string };
}): string {
  if (a.localMode) {
    const url = new URL(requireRelay(a.relayOrigin));
    const proto = url.protocol === "https:" ? "wss:" : "ws:";
    return `${proto}//${url.host}/ws`;
  }
  const proto = a.location.protocol === "https:" ? "wss:" : "ws:";
  return `${proto}//${a.location.host}/ws`;
}

/** Invite / QR link. In local mode a phone with no internet must reach the LAN relay. */
export function buildJoinUrl(a: {
  code: string;
  joinToken?: string;
  localMode: boolean;
  relayOrigin?: string;
  locationOrigin: string;
}): string {
  const origin = a.localMode ? new URL(requireRelay(a.relayOrigin)).origin : a.locationOrigin;
  const q = new URLSearchParams({ c: a.code });
  if (a.joinToken) q.set("t", a.joinToken);
  return `${origin}/join?${q.toString()}`;
}

export function describeRoomClosed(reason: "host_left" | "idle" | "explicit", localMode: boolean): string {
  const where = localMode ? " on the local network" : "";
  switch (reason) {
    case "host_left":
      return `The host closed the room${where}.`;
    case "idle":
      return `The room${where} closed after being idle.`;
    default:
      return `The room${where} was closed.`;
  }
}
