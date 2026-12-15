import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { NowPlaying } from "./NowPlaying";

const base = {
  title: "Song",
  subtitle: "Band · LP",
  artwork: "hall" as const,
  favorite: false,
  canFavorite: false,
  onToggleFavorite: () => undefined,
};
const html = (over: Record<string, unknown> = {}) => renderToStaticMarkup(<NowPlaying {...base} {...over} />);

describe("NowPlaying footer tile", () => {
  test("shows the gradient tile when there is no artwork image", () => {
    const out = html();
    expect(out).not.toContain("<img");
    expect(out).toContain("Song");
  });

  test("shows the OS artwork image when given one, with empty alt text", () => {
    const out = html({ artworkUrl: "https://i.scdn.co/x.jpg" });
    expect(out).toContain('<img');
    expect(out).toContain('src="https://i.scdn.co/x.jpg"');
    expect(out).toContain('alt=""');
  });

  test("marks a paused OS track", () => {
    expect(html({ paused: true })).toContain("Paused");
    expect(html({ paused: false })).not.toContain("Paused");
  });

  test("says which app the track is from, only for OS tracks", () => {
    expect(html({ sourceLabel: "Spotify" })).toContain("Spotify");
    expect(html()).not.toContain("Spotify");
  });

  test("the favourite button is hidden for OS tracks (they are not in the room's library)", () => {
    expect(html({ hideFavorite: true })).not.toContain("favourites");
    expect(html()).toContain("favourites");
  });
});
