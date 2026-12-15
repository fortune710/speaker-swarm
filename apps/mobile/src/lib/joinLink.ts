import { isValidRoomCode, normalizeRoomCode } from "@swarm/core/protocol";

export interface JoinTarget {
  /** Normalised 4-character room code. */
  code: string;
  /** Signed join token from a QR link, if present. */
  joinToken?: string;
  /** Origin of the server that issued the link, e.g. `https://swarm.example.com`. */
  origin?: string;
}

/**
 * Parse what a user typed or a QR code contained into a join target.
 *
 * Accepts a bare 4-character code ("abcd") or a join link
 * (`https://host/join?c=ABCD&t=TOKEN`). Returns null when no valid code is found.
 */
export function parseJoinInput(raw: string): JoinTarget | null {
  const input = raw.trim();
  if (!input) return null;

  const link = parseLink(input);
  if (link) {
    const code = normalizeRoomCode(link.searchParams.get("c") ?? "");
    if (!isValidRoomCode(code)) return null;
    const joinToken = link.searchParams.get("t") ?? undefined;
    return { code, joinToken, origin: link.origin };
  }

  const code = normalizeRoomCode(input);
  return isValidRoomCode(code) ? { code } : null;
}

function parseLink(input: string): URL | null {
  if (!/^https?:\/\//i.test(input)) return null;
  try {
    return new URL(input);
  } catch {
    return null;
  }
}

/** WebSocket URL for the signaling server behind an http(s) origin. */
export function signalingUrlForOrigin(origin: string): string {
  const url = new URL(origin);
  const scheme = url.protocol === "https:" ? "wss:" : "ws:";
  return `${scheme}//${url.host}/ws`;
}

/** http(s) origin of the server behind a ws(s) signaling URL. */
export function originForSignalingUrl(signalingUrl: string | undefined): string | undefined {
  if (!signalingUrl) return undefined;
  try {
    const url = new URL(signalingUrl);
    const scheme = url.protocol === "wss:" ? "https:" : "http:";
    return `${scheme}//${url.host}`;
  } catch {
    return undefined;
  }
}

/**
 * The server announces assets as paths like `/rooms/ABCD/assets/id`; the
 * player needs an absolute URL. Returns null when a relative path has no origin to resolve against.
 */
export function resolveAssetUrl(url: string, origin: string | undefined): string | null {
  if (/^https?:\/\//i.test(url)) return url;
  if (!origin) return null;
  try {
    return new URL(url, origin).toString();
  } catch {
    return null;
  }
}
