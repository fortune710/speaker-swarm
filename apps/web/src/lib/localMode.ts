import type { OS } from "./platform";

export function canUseLocalMode(_a: { isTauri: boolean; os: OS }): boolean {
  throw new Error("not implemented");
}

export function resolveSignalingUrl(_a: {
  localMode: boolean;
  relayOrigin?: string;
  location: { protocol: string; host: string };
}): string {
  throw new Error("not implemented");
}

export function buildJoinUrl(_a: {
  code: string;
  joinToken?: string;
  localMode: boolean;
  relayOrigin?: string;
  locationOrigin: string;
}): string {
  throw new Error("not implemented");
}

export function describeRoomClosed(_reason: "host_left" | "idle" | "explicit", _localMode: boolean): string {
  throw new Error("not implemented");
}
