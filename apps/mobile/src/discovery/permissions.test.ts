/// <reference types="bun" />
import { describe, expect, test } from "bun:test";

import { blePermissionsFor } from "./permissions";

describe("BLE runtime permissions", () => {
  test("Android 12+ asks for Bluetooth scan and advertise only", () => {
    expect(blePermissionsFor("android", 33)).toEqual(["android.permission.BLUETOOTH_SCAN", "android.permission.BLUETOOTH_ADVERTISE"]);
  });

  test("Android 10 and 11 need fine location to see scan results", () => {
    expect(blePermissionsFor("android", 30)).toEqual(["android.permission.ACCESS_FINE_LOCATION"]);
    expect(blePermissionsFor("android", 29)).toEqual(["android.permission.ACCESS_FINE_LOCATION"]);
  });

  test("iOS prompts on first use, so there is nothing to request up front", () => {
    expect(blePermissionsFor("ios", 17)).toEqual([]);
  });
});
