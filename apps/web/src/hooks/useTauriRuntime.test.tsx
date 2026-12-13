import { afterEach, describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { useTauriRuntime } from "./useTauriRuntime";

const g = globalThis as { __TAURI_INTERNALS__?: unknown };

function Probe() {
  return <span>{useTauriRuntime() ? "tauri" : "web"}</span>;
}

afterEach(() => {
  delete g.__TAURI_INTERNALS__;
});

describe("useTauriRuntime", () => {
  test("web when Tauri internals are absent", () => {
    expect(renderToStaticMarkup(<Probe />)).toContain("web");
  });
  test("tauri when Tauri internals are present", () => {
    g.__TAURI_INTERNALS__ = {};
    expect(renderToStaticMarkup(<Probe />)).toContain("tauri");
  });
});
