import { afterEach, describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { canUseNativeOutput } from "../lib/nativeOutput";
import { BluetoothSpeakersPanel, type BluetoothSpeakersPanelProps } from "./BluetoothSpeakersPanel";

const g = globalThis as { __TAURI_INTERNALS__?: unknown };
const noop = () => undefined;

afterEach(() => {
  delete g.__TAURI_INTERNALS__;
});

const endpoints = [
  { id: "mbp", name: "MacBook Pro Speakers", bluetooth: false, isDefault: true },
  { id: "jbl", name: "JBL Flip 6", bluetooth: true, isDefault: false },
];

const html = (over: Partial<BluetoothSpeakersPanelProps> = {}, os: "macos" | "ios" | "android" = "macos") =>
  renderToStaticMarkup(
    <BluetoothSpeakersPanel
      endpoints={endpoints}
      selected={[]}
      offsets={{}}
      running={false}
      onToggle={noop}
      onStart={noop}
      onStop={noop}
      onOffset={noop}
      platform={{ os }}
      {...over}
    />,
  );

describe("canUseNativeOutput", () => {
  test("is true only for desktop Tauri", () => {
    expect(canUseNativeOutput({ isTauri: true, os: "windows" })).toBe(true);
    expect(canUseNativeOutput({ isTauri: false, os: "windows" })).toBe(false);
    expect(canUseNativeOutput({ isTauri: true, os: "ios" })).toBe(false);
  });
});

describe("BluetoothSpeakersPanel", () => {
  test("renders nothing in a plain browser", () => {
    expect(html()).toBe("");
  });

  test("renders nothing for Tauri on iOS or Android", () => {
    g.__TAURI_INTERNALS__ = {};
    expect(html({}, "ios")).toBe("");
    expect(html({}, "android")).toBe("");
  });

  test("lists every output and flags the Bluetooth ones", () => {
    g.__TAURI_INTERNALS__ = {};
    const out = html();
    expect(out).toContain("MacBook Pro Speakers");
    expect(out).toContain("JBL Flip 6");
    expect(out.match(/Bluetooth<\/span>/g)?.length).toBe(1);
  });

  test("says how to get a speaker to appear when there are none", () => {
    g.__TAURI_INTERNALS__ = {};
    expect(html({ endpoints: [] })).toContain("Bluetooth settings");
  });

  test("shows each selected speaker's delay and nudge buttons only for selected ones", () => {
    g.__TAURI_INTERNALS__ = {};
    const out = html({ selected: ["jbl"], offsets: { jbl: 120 } });
    expect(out).toContain("120 ms");
    expect(out).toContain("Increase delay for JBL Flip 6");
    expect(out).not.toContain("Increase delay for MacBook Pro Speakers");
  });

  test("start is disabled until a speaker is chosen, and becomes stop while running", () => {
    g.__TAURI_INTERNALS__ = {};
    expect(html({ selected: [] })).toMatch(/<button[^>]*\sdisabled=""[^>]*>Play to selected speakers/);
    expect(html({ selected: ["jbl"] })).not.toMatch(/<button[^>]*\sdisabled=""[^>]*>Play to selected speakers/);
    expect(html({ selected: ["jbl"], running: true })).toContain("Stop");
  });

  test("tells the host that live system audio must be running", () => {
    g.__TAURI_INTERNALS__ = {};
    expect(html()).toContain("system audio");
  });

  test("shows an error", () => {
    g.__TAURI_INTERNALS__ = {};
    expect(html({ error: "JBL Flip 6 disconnected" })).toContain("JBL Flip 6 disconnected");
  });
});
