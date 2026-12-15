import type { NowPlayingInfo } from "./tauriBridge";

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
  void a;
  throw new Error("not implemented");
}
