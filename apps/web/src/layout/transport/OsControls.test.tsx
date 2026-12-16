import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { TransportControls } from "./TransportControls";

const noop = () => undefined;
const base = {
  playing: false,
  positionMs: 0,
  durationMs: 180000,
  isHost: true,
  hasTrack: true,
  shuffle: false,
  repeat: "off" as const,
  canShuffle: false,
  canNext: true,
  onPlayPause: noop,
  onSeek: noop,
  onShuffle: noop,
  onPrev: noop,
  onNext: noop,
  onRepeat: noop,
};
const html = (over: Record<string, unknown> = {}) => renderToStaticMarkup(<TransportControls {...base} {...over} />);
/** The opening tag of the button with this accessible label. */
const isDisabled = (tag: string) => /\sdisabled(=|\s|>)/.test(tag);
const button = (out: string, label: string) => out.match(new RegExp(`<button[^>]*aria-label="${label}"[^>]*>`))?.[0] ?? "";

describe("TransportControls driving the OS player", () => {
  test("play/pause, previous and next are enabled for the host", () => {
    const out = html({ osControlled: true });
    for (const l of ["Play", "Previous", "Next"]) expect(isDisabled(button(out, l))).toBe(false);
  });

  test("shuffle, repeat and the progress bar stay disabled because the OS player gives no way to set them", () => {
    const out = html({ osControlled: true, canShuffle: true });
    expect(isDisabled(button(out, "Shuffle off"))).toBe(true);
    expect(isDisabled(button(out, "Repeat off"))).toBe(true);
    expect(out).toMatch(/<input[^>]*\sdisabled/);
  });

  test("the same fixture does allow seeking when the OS player is not the source", () => {
    expect(html({ osControlled: false })).not.toMatch(/<input[^>]*\sdisabled/);
  });

  test("a guest still cannot press anything", () => {
    const out = html({ osControlled: true, isHost: false });
    for (const l of ["Play", "Previous", "Next"]) expect(isDisabled(button(out, l))).toBe(true);
  });
});
