import { afterEach, describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { LocalModeToggle } from "./LocalModeToggle";

const g = globalThis as { __TAURI_INTERNALS__?: unknown };
const noop = () => undefined;

afterEach(() => {
  delete g.__TAURI_INTERNALS__;
});

const html = (os: "macos" | "windows" | "linux" | "ios" | "android" | "unknown", enabled = false) =>
  renderToStaticMarkup(<LocalModeToggle enabled={enabled} onChange={noop} platform={{ os }} />);

describe("LocalModeToggle", () => {
  test("renders nothing in a plain browser, even on a desktop OS", () => {
    expect(html("macos")).toBe("");
    expect(html("windows")).toBe("");
  });

  test("renders on desktop Tauri (macOS, Windows, Linux)", () => {
    g.__TAURI_INTERNALS__ = {};
    for (const os of ["macos", "windows", "linux"] as const) {
      expect(html(os)).toContain("local network");
    }
  });

  test("renders nothing for Tauri on iOS or Android", () => {
    g.__TAURI_INTERNALS__ = {};
    expect(html("ios")).toBe("");
    expect(html("android")).toBe("");
  });

  test("reflects the enabled state", () => {
    g.__TAURI_INTERNALS__ = {};
    expect(html("macos", true)).toContain('aria-checked="true"');
    expect(html("macos", false)).toContain('aria-checked="false"');
  });
});
