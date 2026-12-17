import type { NowPlaying } from "../../modules/swarm-audio";
import type { NowPlayingApi } from "./NowPlayingTracker";

/**
 * Several players behind one footer (Apple Music and Spotify on iOS). A playing source beats a
 * paused one; ties go to the earlier source. Controls go to whichever supplied the track on screen.
 */
export function combineNowPlaying(sources: NowPlayingApi[]): NowPlayingApi {
  let active: NowPlayingApi | null = null;
  return {
    async current() {
      const results = await Promise.all(sources.map((s) => s.current().catch(() => null)));
      let best: { np: NowPlaying; src: NowPlayingApi } | null = null;
      results.forEach((np, i) => {
        if (!np) return;
        if (!best || (np.playing && !best.np.playing)) best = { np, src: sources[i]! };
      });
      const pick = best as { np: NowPlaying; src: NowPlayingApi } | null;
      active = pick?.src ?? null;
      return pick?.np ?? null;
    },
    async control(c) {
      return active ? active.control(c) : false;
    },
  };
}
