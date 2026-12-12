import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { transportAvailability, type PlaylistState } from "@/lib/playlist";
import { TransportControls } from "./TransportControls";

const noop = () => undefined;

function render(state: PlaylistState, isHost = true) {
  const a = transportAvailability(state, isHost);
  return renderToStaticMarkup(
    <TransportControls
      playing
      positionMs={500}
      durationMs={2000}
      isHost={isHost}
      hasTrack={state.currentId !== null}
      shuffle={state.shuffle}
      repeat={state.repeat}
      canShuffle={a.shuffle}
      canNext={a.next}
      onPlayPause={noop}
      onSeek={noop}
      onShuffle={noop}
      onPrev={noop}
      onNext={noop}
      onRepeat={noop}
    />,
  );
}

/** Whether the button with this accessible name renders with the `disabled` attribute. */
function isDisabled(html: string, label: string): boolean {
  const tag = new RegExp(`<button[^>]*aria-label="${label}"[^>]*>`).exec(html)?.[0];
  if (!tag) throw new Error(`no button labelled "${label}"`);
  return /\sdisabled(=|\s|>)/.test(tag);
}

const lone = (over: Partial<PlaylistState> = {}): PlaylistState => ({
  ids: ["only"],
  currentId: "only",
  history: [],
  shuffle: false,
  repeat: "off",
  ...over,
});

describe("TransportControls buttons", () => {
  test("lone track, repeat off: Next and Shuffle are disabled, Previous and Repeat are not", () => {
    const html = render(lone());
    expect(isDisabled(html, "Next")).toBe(true);
    expect(isDisabled(html, "Shuffle off")).toBe(true);
    expect(isDisabled(html, "Previous")).toBe(false);
    expect(isDisabled(html, "Repeat off")).toBe(false);
  });

  test("lone track, repeat on: Next is enabled (it replays), Shuffle stays disabled", () => {
    const html = render(lone({ repeat: "all" }));
    expect(isDisabled(html, "Next")).toBe(false);
    expect(isDisabled(html, "Shuffle off")).toBe(true);
    expect(isDisabled(html, "Repeat all")).toBe(false);
    expect(isDisabled(html, "Previous")).toBe(false);
  });

  test("several tracks: everything is enabled", () => {
    const html = render({ ...lone(), ids: ["a", "b", "c"], currentId: "a" });
    for (const l of ["Next", "Shuffle off", "Previous", "Repeat off"]) {
      expect(isDisabled(html, l)).toBe(false);
    }
  });

  test("no track loaded: Previous and Next are disabled", () => {
    const html = render({ ...lone(), ids: ["a", "b"], currentId: null });
    expect(isDisabled(html, "Previous")).toBe(true);
    expect(isDisabled(html, "Next")).toBe(true);
  });

  test("non-host: every transport button is disabled", () => {
    const html = render({ ...lone(), ids: ["a", "b", "c"], currentId: "a", repeat: "all" }, false);
    for (const l of ["Next", "Shuffle off", "Previous", "Repeat all", "Play", "Pause"]) {
      if (new RegExp(`aria-label="${l}"`).test(html)) expect(isDisabled(html, l)).toBe(true);
    }
  });

  test("repeat-one shows its badge and an accessible name", () => {
    const html = render(lone({ repeat: "one" }));
    expect(html).toContain('aria-label="Repeat one"');
    expect(html).toContain(">1<");
  });
});
