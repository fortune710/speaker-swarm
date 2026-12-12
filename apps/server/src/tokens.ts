import { createHmac, timingSafeEqual } from "node:crypto";

export function signJoinToken(
  secret: string,
  payload: { code: string; exp: number },
): string {
  const body = Buffer.from(JSON.stringify(payload)).toString("base64url");
  const sig = createHmac("sha256", secret).update(body).digest("base64url");
  return `${body}.${sig}`;
}

export function verifyJoinToken(
  secret: string,
  token: string,
  nowMs: number,
): { code: string; exp: number } | null {
  const parts = token.split(".");
  if (parts.length !== 2) return null;
  const [body, sig] = parts as [string, string];
  const expected = createHmac("sha256", secret).update(body).digest("base64url");
  const a = Buffer.from(sig);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
  try {
    const payload = JSON.parse(Buffer.from(body, "base64url").toString("utf8")) as {
      code: string;
      exp: number;
    };
    if (typeof payload.code !== "string" || typeof payload.exp !== "number") {
      return null;
    }
    if (payload.exp < nowMs) return null;
    return payload;
  } catch {
    return null;
  }
}

export function randomId(bytes = 16): string {
  return Buffer.from(crypto.getRandomValues(new Uint8Array(bytes))).toString("base64url");
}
