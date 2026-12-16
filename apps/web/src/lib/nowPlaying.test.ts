import { describe, expect, test } from "bun:test";
import { footerTrack, transportHandlers, transportState } from "./nowPlaying";
import type { NowPlayingInfo } from "./tauriBridge";

const own = { title: "Flying Bee", subtitle: "60-second demo pack" };
const os = (over: Partial<NowPlayingInfo> = {}): NowPlayingInfo => ({
  title: "Song",
  artist: "Band",
  album: "LP",
  artwork: "https://i.scdn.co/x.jpg",
  playing: true,
  sourceApp: "Spotify",
  ...over,
});
const call = (over: Partial<Parameters<typeof footerTrack>[0]> = {}) =>
  footerTrack({ os: os(), own, systemAudioLive: true, ...over });

describe("footerTrack", () => {
  test("shows the OS track while system audio is live", () => {
    const t = call();
    expect(t.fromOs).toBe(true);
    expect(t.title).toBe("Song");
    expect(t.subtitle).toBe("Band · LP");
    expect(t.artworkUrl).toBe("https://i.scdn.co/x.jpg");
    expect(t.paused).toBe(false);
  });

  test("keeps the loaded track when system audio is not live", () => {
    const t = call({ systemAudioLive: false });
    expect(t).toEqual({ title: "Flying Bee", subtitle: "60-second demo pack", fromOs: false, paused: false });
  });

  test("keeps the loaded track when the OS reports nothing", () => {
    expect(call({ os: null }).fromOs).toBe(false);
  });

  test("a paused OS player still shows its track, marked paused", () => {
    const t = call({ os: os({ playing: false }) });
    expect(t.fromOs).toBe(true);
    expect(t.paused).toBe(true);
  });

  test("subtitle skips empty artist or album", () => {
    expect(call({ os: os({ album: "" }) }).subtitle).toBe("Band");
    expect(call({ os: os({ artist: "" }) }).subtitle).toBe("LP");
    expect(call({ os: os({ artist: "", album: "" }) }).subtitle).toBeUndefined();
  });

  test("https artwork is kept even in local-only mode (an unreachable image falls back to the default cover), inline artwork too", () => {
    expect(call().artworkUrl).toBe("https://i.scdn.co/x.jpg");
    const inline = "data:image/png;base64,AAAA";
    expect(call({ os: os({ artwork: inline }) }).artworkUrl).toBe(inline);
  });

  test("artwork that is not https or an image data URL is never used", () => {
    expect(call({ os: os({ artwork: "javascript:alert(1)" }) }).artworkUrl).toBeUndefined();
    expect(call({ os: os({ artwork: "http://x/y.png" }) }).artworkUrl).toBeUndefined();
    expect(call({ os: os({ artwork: "data:text/html,hi" }) }).artworkUrl).toBeUndefined();
  });

  test("an empty title falls back to the artist, never a blank footer", () => {
    expect(call({ os: os({ title: "", artist: "Band" }) }).title).toBe("Band");
  });
});

describe("canUseNowPlaying", () => {
  test("is true only for desktop Tauri", async () => {
    const { canUseNowPlaying } = await import("./nowPlaying");
    expect(canUseNowPlaying({ isTauri: true, os: "macos" })).toBe(true);
    expect(canUseNowPlaying({ isTauri: false, os: "macos" })).toBe(false);
    expect(canUseNowPlaying({ isTauri: true, os: "android" })).toBe(false);
  });
});

describe("transportState", () => {
  const mine = { playing: false, hasTrack: false, canNext: false };

  test("while the OS player is the source the buttons follow it, not the room's own playback", () => {
    const t = transportState({ fromOs: true, osPlaying: true, own: mine });
    expect(t).toEqual({ playing: true, hasTrack: true, canNext: true, osControlled: true });
    expect(transportState({ fromOs: true, osPlaying: false, own: mine }).playing).toBe(false);
  });

  test("otherwise the room's own playback state is used unchanged (web is unaffected)", () => {
    const own2 = { playing: true, hasTrack: true, canNext: false };
    expect(transportState({ fromOs: false, osPlaying: true, own: own2 })).toEqual({ ...own2, osControlled: false });
  });
});

describe("transportHandlers", () => {
  function setup(fromOs: boolean) {
    const log: string[] = [];
    const h = transportHandlers({
      fromOs,
      sendOs: (c) => log.push(`os:${c}`),
      own: {
        playPause: () => log.push("own:playPause"),
        prev: () => log.push("own:prev"),
        next: () => log.push("own:next"),
      },
    });
    h.onPlayPause();
    h.onPrev();
    h.onNext();
    return log;
  }

  test("presses go to the OS player while it is the source", () => {
    expect(setup(true)).toEqual(["os:playPause", "os:previous", "os:next"]);
  });

  test("presses go to the room's own playback otherwise", () => {
    expect(setup(false)).toEqual(["own:playPause", "own:prev", "own:next"]);
  });
});
