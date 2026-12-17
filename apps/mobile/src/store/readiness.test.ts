/// <reference types="bun" />
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { checkStoreReadiness, renderChecklist } from "./readiness";

const app = JSON.parse(readFileSync(join(import.meta.dir, "../../app.json"), "utf8"));

const good = () => structuredClone(app);

describe("store readiness", () => {
  test("the real app.json passes", () => {
    const failed = checkStoreReadiness(app).filter((c) => !c.pass);
    expect(failed).toEqual([]);
  });

  test("the microphone text must say it is only used during calibration", () => {
    const a = good();
    const audio = a.expo.plugins.find((p: unknown) => Array.isArray(p) && p[0] === "expo-audio");
    audio[1].microphonePermission = "We use the microphone.";
    expect(checkStoreReadiness(a).find((c) => c.id === "mic-copy")?.pass).toBe(false);
  });

  test("background recording must stay off", () => {
    const a = good();
    a.expo.plugins.find((p: unknown) => Array.isArray(p) && p[0] === "expo-audio")[1].enableBackgroundRecording = true;
    expect(checkStoreReadiness(a).find((c) => c.id === "no-bg-recording")?.pass).toBe(false);
  });

  test("every iOS privacy string the features need is present", () => {
    const a = good();
    delete a.expo.ios.infoPlist.NSBluetoothAlwaysUsageDescription;
    delete a.expo.ios.infoPlist.NSLocalNetworkUsageDescription;
    const r = checkStoreReadiness(a);
    expect(r.find((c) => c.id === "ios-bluetooth")?.pass).toBe(false);
    expect(r.find((c) => c.id === "ios-local-network")?.pass).toBe(false);
  });

  test("the Apple Music text says the track stays on the phone", () => {
    const a = good();
    a.expo.ios.infoPlist.NSAppleMusicUsageDescription = "We need music.";
    expect(checkStoreReadiness(a).find((c) => c.id === "ios-apple-music")?.pass).toBe(false);
    delete a.expo.ios.infoPlist.NSAppleMusicUsageDescription;
    expect(checkStoreReadiness(a).find((c) => c.id === "ios-apple-music")?.pass).toBe(false);
  });

  test("an Android permission with no written justification fails (no silent additions)", () => {
    const a = good();
    a.expo.android.permissions.push("android.permission.ACCESS_FINE_LOCATION");
    const c = checkStoreReadiness(a).find((x) => x.id === "android-permissions");
    expect(c?.pass).toBe(false);
    expect(c?.detail).toContain("ACCESS_FINE_LOCATION");
  });

  test("the rendered checklist lists every check with a mark", () => {
    const md = renderChecklist(checkStoreReadiness(app));
    expect(md).toContain("- [x]");
    expect(md.split("\n").filter((l) => l.startsWith("- [")).length).toBe(checkStoreReadiness(app).length);
  });
});
