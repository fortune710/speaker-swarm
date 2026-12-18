import * as AuthSession from "expo-auth-session";
import * as SecureStore from "expo-secure-store";
import * as WebBrowser from "expo-web-browser";
import { useCallback, useEffect, useState } from "react";

import { createSpotifyApi } from "./spotifyApi";
import { SpotifyTokenStore } from "./spotifyTokens";

WebBrowser.maybeCompleteAuthSession();

const KEY = "swarm.spotify.tokens";
/** Register a Spotify app (free), add this redirect URI to it, and set its client id in the build env. */
export const SPOTIFY_CLIENT_ID = process.env.EXPO_PUBLIC_SPOTIFY_CLIENT_ID ?? "";
const SCOPES = ["user-read-currently-playing", "user-read-playback-state", "user-modify-playback-state"];
const DISCOVERY = {
  authorizationEndpoint: "https://accounts.spotify.com/authorize",
  tokenEndpoint: "https://accounts.spotify.com/api/token",
};

export const spotifyAvailable = SPOTIFY_CLIENT_ID.length > 0;

export const spotifyTokens = new SpotifyTokenStore({
  clientId: SPOTIFY_CLIENT_ID,
  storage: {
    get: () => SecureStore.getItemAsync(KEY),
    set: (v) => SecureStore.setItemAsync(KEY, v),
    remove: () => SecureStore.deleteItemAsync(KEY),
  },
  fetch: ((url: string, init: RequestInit) => fetch(url, init)) as never,
});

export const spotifyApi = createSpotifyApi({ fetch: ((url: string, init: RequestInit) => fetch(url, init)) as never, tokens: spotifyTokens });

/** Connect / disconnect state for the host screen. PKCE sign-in in the system browser. */
export function useSpotifyConnection() {
  const [connected, setConnected] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const redirectUri = AuthSession.makeRedirectUri({ scheme: "swarmspeaker", path: "spotify" });
  const [request, , promptAsync] = AuthSession.useAuthRequest(
    { clientId: SPOTIFY_CLIENT_ID || "unset", scopes: SCOPES, redirectUri, usePKCE: true },
    DISCOVERY,
  );

  useEffect(() => {
    void spotifyTokens.isConnected().then(setConnected);
  }, []);

  const connect = useCallback(async () => {
    setError(null);
    try {
      const result = await promptAsync();
      if (result.type !== "success" || !request?.codeVerifier) return;
      await spotifyTokens.exchangeCode({ code: result.params.code!, verifier: request.codeVerifier, redirectUri });
      setConnected(true);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not connect to Spotify");
    }
  }, [promptAsync, request, redirectUri]);

  const disconnect = useCallback(async () => {
    await spotifyTokens.disconnect();
    setConnected(false);
  }, []);

  return { connected, error, connect, disconnect, ready: !!request };
}
