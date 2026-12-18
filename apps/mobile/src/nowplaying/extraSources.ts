import { Platform } from "react-native";

import type { NowPlayingApi } from "./NowPlayingTracker";

/**
 * Players the OS cannot report on iOS. Spotify is read through its Web API once the user connects
 * it; Android already sees Spotify through media sessions. Loaded lazily so the auth and keychain
 * modules are only touched in the app.
 */
export function extraNowPlayingSources(): NowPlayingApi[] {
  if (Platform.OS !== "ios") return [];
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const m = require("./spotifyConnect") as typeof import("./spotifyConnect");
    return m.spotifyAvailable ? [m.spotifyApi] : [];
  } catch {
    return [];
  }
}
