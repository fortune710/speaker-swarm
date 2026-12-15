import { useEffect, useState } from "react";
import { getNowPlaying, onNowPlayingChanged, setNowPlayingActive, type NowPlayingInfo } from "../lib/tauriBridge";

/**
 * What the OS is playing, or null. Reads the OS only while `enabled` (desktop app, host on
 * system audio), so macOS does not ask for player permission until the host actually needs it.
 */
export function useNowPlaying(enabled: boolean): NowPlayingInfo | null {
  const [now, setNow] = useState<NowPlayingInfo | null>(null);

  useEffect(() => {
    if (!enabled) {
      setNow(null);
      return;
    }
    let cancelled = false;
    let off: (() => void) | undefined;
    void onNowPlayingChanged((n) => {
      if (!cancelled) setNow(n);
    }).then((u) => (cancelled ? u() : (off = u)));
    void setNowPlayingActive(true)
      .then(() => getNowPlaying())
      .then((n) => {
        if (!cancelled && n) setNow(n);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
      off?.();
      void setNowPlayingActive(false).catch(() => undefined);
    };
  }, [enabled]);

  return now;
}
