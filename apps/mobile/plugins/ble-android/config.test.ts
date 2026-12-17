/// <reference types="bun" />
import { describe, expect, test } from "bun:test";

import { applyBlePermissions } from "./config";

function manifest(perms: Array<Record<string, string>> = []) {
  return { manifest: { "uses-permission": perms.map((a) => ({ $: a })) } };
}

describe("Android BLE manifest", () => {
  test("BLUETOOTH_SCAN is flagged neverForLocation so Android 12+ delivers scan results without location", () => {
    const m = applyBlePermissions(manifest([{ "android:name": "android.permission.BLUETOOTH_SCAN" }]));
    const scan = m.manifest["uses-permission"].find((p) => p.$["android:name"] === "android.permission.BLUETOOTH_SCAN");
    expect(scan?.$["android:usesPermissionFlags"]).toBe("neverForLocation");
  });

  test("adds the legacy Bluetooth and location permissions, capped at API 30", () => {
    const m = applyBlePermissions(manifest());
    const byName = Object.fromEntries(m.manifest["uses-permission"].map((p) => [p.$["android:name"], p.$]));
    for (const name of [
      "android.permission.BLUETOOTH",
      "android.permission.BLUETOOTH_ADMIN",
      "android.permission.ACCESS_FINE_LOCATION",
    ]) {
      expect(byName[name]?.["android:maxSdkVersion"]).toBe("30");
    }
  });

  test("is idempotent", () => {
    const once = applyBlePermissions(manifest());
    const twice = applyBlePermissions(once);
    expect(twice.manifest["uses-permission"]).toHaveLength(once.manifest["uses-permission"].length);
  });
});
