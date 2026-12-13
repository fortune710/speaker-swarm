/// <reference types="bun" />
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import {
  PERMISSION_COPY,
  permissionActionLabel,
  toPermissionState,
} from "./permissionState";

describe("toPermissionState", () => {
  test("granted", () => {
    expect(toPermissionState({ granted: true, canAskAgain: true, status: "granted" })).toBe("granted");
  });

  test("undetermined means we have not asked yet", () => {
    expect(toPermissionState({ granted: false, canAskAgain: true, status: "undetermined" })).toBe(
      "undetermined",
    );
  });

  test("denied but can ask again", () => {
    expect(toPermissionState({ granted: false, canAskAgain: true, status: "denied" })).toBe("denied");
  });

  test("denied and cannot ask again is blocked (needs system settings)", () => {
    expect(toPermissionState({ granted: false, canAskAgain: false, status: "denied" })).toBe("blocked");
  });

  test("a missing response is treated as undetermined", () => {
    expect(toPermissionState(null)).toBe("undetermined");
    expect(toPermissionState(undefined)).toBe("undetermined");
  });
});

describe("permissionActionLabel", () => {
  test("asks, re-asks, opens settings, or confirms", () => {
    expect(permissionActionLabel("undetermined")).toBe("Allow");
    expect(permissionActionLabel("denied")).toBe("Allow");
    expect(permissionActionLabel("blocked")).toBe("Open Settings");
    expect(permissionActionLabel("granted")).toBe("Allowed");
  });
});

describe("permission copy", () => {
  test("microphone explanation says it is for calibration only", () => {
    expect(PERMISSION_COPY.microphone.reason.toLowerCase()).toContain("calibration");
    expect(PERMISSION_COPY.microphone.reason.toLowerCase()).toContain("never leaves");
  });

  test("camera explains QR scanning and notifications explain background playback", () => {
    expect(PERMISSION_COPY.camera.reason.toLowerCase()).toContain("qr");
    expect(PERMISSION_COPY.notifications.reason.toLowerCase()).toContain("playing");
  });

  test("the native iOS mic prompt in app.json carries the calibration-only explanation", () => {
    const appJson = JSON.parse(readFileSync(join(import.meta.dir, "../../app.json"), "utf8"));
    const audioPlugin = appJson.expo.plugins.find(
      (p: unknown) => Array.isArray(p) && p[0] === "expo-audio",
    );
    const text: string = audioPlugin[1].microphonePermission;
    expect(text.toLowerCase()).toContain("calibration");
    expect(text.toLowerCase()).toContain("never leaves");
  });

  test("the native camera prompt in app.json explains QR scanning", () => {
    const appJson = JSON.parse(readFileSync(join(import.meta.dir, "../../app.json"), "utf8"));
    const cameraPlugin = appJson.expo.plugins.find(
      (p: unknown) => Array.isArray(p) && p[0] === "expo-camera",
    );
    expect(String(cameraPlugin[1].cameraPermission).toLowerCase()).toContain("qr");
  });
});
