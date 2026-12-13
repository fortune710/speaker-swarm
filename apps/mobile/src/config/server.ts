import { signalingUrlForOrigin } from "@/lib/joinLink";

/**
 * Default signaling origin, baked in at build time via `EXPO_PUBLIC_SWARM_SERVER_URL`
 * (for example `https://swarm.example.com`). A scanned QR link carries its own origin,
 * which takes priority, so one build can join cloud rooms and LAN-relay rooms.
 */
export const DEFAULT_SERVER_ORIGIN: string | undefined = process.env.EXPO_PUBLIC_SWARM_SERVER_URL;

export function defaultSignalingUrl(): string | undefined {
  return DEFAULT_SERVER_ORIGIN ? signalingUrlForOrigin(DEFAULT_SERVER_ORIGIN) : undefined;
}
