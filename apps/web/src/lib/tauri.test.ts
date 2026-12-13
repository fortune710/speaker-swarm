import { describe, expect, test } from "bun:test";
import { isTauriRuntime } from "./tauri";

describe("isTauriRuntime", () => {
  test("true when Tauri injects its internals", () => {
    expect(isTauriRuntime({ __TAURI_INTERNALS__: {} })).toBe(true);
  });
  test("false in a plain browser", () => {
    expect(isTauriRuntime({})).toBe(false);
  });
  test("false when there is no window (SSR / tests)", () => {
    expect(isTauriRuntime(undefined)).toBe(false);
  });
});
