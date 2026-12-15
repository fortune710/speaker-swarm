import { isDesktopOS, type OS } from "./platform";
import type { NowPlayingInfo } from "./tauriBridge";

/** Reading what the OS plays exists only in the desktop app, never on web or mobile. */
export function canUseNowPlaying(a: { isTauri: boolean; os: OS }): boolean {
  return a.isTauri && isDesktopOS(a.os);
}

export interface FooterTrack {
  title: string;
  subtitle?: string;
  /** Image to show instead of the gradient tile, when the OS gave one. */
  artworkUrl?: string;
  /** True when the footer is showing what the OS plays rather than a loaded track. */
  fromOs: boolean;
  /** The OS player is paused (footer still shows the track). */
  paused: boolean;
}

/**
 * What the footer should show. The OS track replaces the room's own track only while the host
 * is streaming system audio; otherwise the host page keeps showing its loaded track.
 * Remote artwork is dropped in local-only mode so that mode never contacts the internet.
 */
export function footerTrack(a: {
  os: NowPlayingInfo | null;
  own: { title: string; subtitle?: string };
  systemAudioLive: boolean;
  localOnly: boolean;
}): FooterTrack {
  const np = a.systemAudioLive ? a.os : null;
  if (!np) return { title: a.own.title, subtitle: a.own.subtitle, fromOs: false, paused: false };
  const titleFromArtist = np.title === "";
  const title = titleFromArtist ? np.artist : np.title;
  const parts = [titleFromArtist ? "" : np.artist, np.album].filter((p) => p !== "");
  return {
    title,
    subtitle: parts.length ? parts.join(" · ") : undefined,
    artworkUrl: safeArtwork(np.artwork, a.localOnly),
    fromOs: true,
    paused: !np.playing,
  };
}

function safeArtwork(url: string | null, localOnly: boolean): string | undefined {
  if (!url) return undefined;
  if (/^data:image\/(png|jpeg);base64,/.test(url)) return url;
  if (url.startsWith("https://") && !localOnly) return url;
  return undefined;
}
