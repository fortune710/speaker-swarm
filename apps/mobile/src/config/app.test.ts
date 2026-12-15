/// <reference types="bun" />
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { APP_PACKAGE } from "./app";

describe("APP_PACKAGE", () => {
  test("matches the Android package and iOS bundle id in app.json", () => {
    const expo = JSON.parse(readFileSync(join(import.meta.dir, "../../app.json"), "utf8")).expo;
    expect(APP_PACKAGE).toBe(expo.android.package);
    expect(APP_PACKAGE).toBe(expo.ios.bundleIdentifier);
  });
});
