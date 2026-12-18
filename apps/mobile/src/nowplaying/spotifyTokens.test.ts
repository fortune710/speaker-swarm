/// <reference types="bun" />
import { describe, expect, test } from "bun:test";

import { SpotifyTokenStore } from "./spotifyTokens";

function setup(resp: Array<{ status: number; body: unknown }>, initial?: string) {
  let saved: string | null = initial ?? null;
  let nowMs = 0;
  const bodies: string[] = [];
  let i = 0;
  const store = new SpotifyTokenStore({
    clientId: "cid",
    storage: { get: async () => saved, set: async (v) => { saved = v; }, remove: async () => { saved = null; } },
    fetch: (async (url: string, init: { body: string }) => {
      expect(url).toBe("https://accounts.spotify.com/api/token");
      bodies.push(init.body);
      const r = resp[Math.min(i++, resp.length - 1)]!;
      return { ok: r.status === 200, status: r.status, json: async () => r.body };
    }) as never,
    now: () => nowMs,
  });
  return { store, bodies, saved: () => saved, advance: (ms: number) => (nowMs += ms) };
}

const saved = (over = {}) => JSON.stringify({ accessToken: "a1", refreshToken: "r1", expiresAt: 3_600_000, ...over });

describe("SpotifyTokenStore", () => {
  test("not connected until a code is exchanged", async () => {
    const s = setup([]);
    expect(await s.store.isConnected()).toBe(false);
    expect(await s.store.get()).toBeNull();
  });

  test("exchanging a code stores the tokens (PKCE, no client secret)", async () => {
    const s = setup([{ status: 200, body: { access_token: "a1", refresh_token: "r1", expires_in: 3600 } }]);
    await s.store.exchangeCode({ code: "c", verifier: "v", redirectUri: "swarmspeaker://spotify" });
    const body = new URLSearchParams(s.bodies[0]);
    expect(Object.fromEntries(body)).toEqual({
      grant_type: "authorization_code",
      code: "c",
      redirect_uri: "swarmspeaker://spotify",
      client_id: "cid",
      code_verifier: "v",
    });
    expect(await s.store.get()).toBe("a1");
    expect(await s.store.isConnected()).toBe(true);
  });

  test("a valid token is returned without a network call", async () => {
    const s = setup([], saved());
    expect(await s.store.get()).toBe("a1");
    expect(s.bodies).toHaveLength(0);
  });

  test("a token about to expire is refreshed, and the rotated refresh token is kept", async () => {
    const s = setup([{ status: 200, body: { access_token: "a2", refresh_token: "r2", expires_in: 3600 } }], saved());
    s.advance(3_600_000 - 30_000);
    expect(await s.store.get()).toBe("a2");
    expect(new URLSearchParams(s.bodies[0]).get("refresh_token")).toBe("r1");
    expect(JSON.parse(s.saved()!).refreshToken).toBe("r2");
  });

  test("refresh keeps the old refresh token when Spotify does not rotate it", async () => {
    const s = setup([{ status: 200, body: { access_token: "a2", expires_in: 3600 } }], saved());
    await s.store.refresh();
    expect(JSON.parse(s.saved()!).refreshToken).toBe("r1");
  });

  test("an invalid grant signs the user out", async () => {
    const s = setup([{ status: 400, body: { error: "invalid_grant" } }], saved());
    expect(await s.store.refresh()).toBeNull();
    expect(await s.store.isConnected()).toBe(false);
  });

  test("a network failure on refresh keeps the connection for next time", async () => {
    const store = new SpotifyTokenStore({
      clientId: "c",
      storage: { get: async () => saved(), set: async () => {}, remove: async () => {} },
      fetch: (async () => { throw new Error("offline"); }) as never,
      now: () => 0,
    });
    expect(await store.refresh()).toBeNull();
    expect(await store.isConnected()).toBe(true);
  });

  test("disconnect forgets everything", async () => {
    const s = setup([], saved());
    await s.store.disconnect();
    expect(s.saved()).toBeNull();
  });
});
