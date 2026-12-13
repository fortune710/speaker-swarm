/// <reference types="bun" />
import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

const root = join(import.meta.dir, "../..");
const repo = join(root, "../..");
const json = (p: string) => JSON.parse(readFileSync(join(root, p), "utf8"));
const appJson = () => json("app.json").expo;

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type PluginOptions = Record<string, any>;

function plugin(name: string): PluginOptions | undefined {
  const entry = appJson().plugins.find((p: unknown) => Array.isArray(p) && p[0] === name);
  return entry?.[1];
}

describe("supported OS versions (PRD §6)", () => {
  // Expo SDK 58 refuses anything below iOS 16.4, so "iOS 16+" is delivered as 16.4+.
  test("iOS 16.4+ deployment target (the lowest SDK 58 supports)", () => {
    expect(plugin("expo-build-properties")?.ios?.deploymentTarget).toBe("16.4");
  });

  test("Android 10+ (API 29) minimum SDK", () => {
    expect(plugin("expo-build-properties")?.android?.minSdkVersion).toBe(29);
  });
});

describe("app identity", () => {
  test("iOS bundle id and Android package match", () => {
    const { ios, android } = appJson();
    expect(ios.bundleIdentifier).toBeTruthy();
    expect(android.package).toBe(ios.bundleIdentifier);
  });

  test("the mic prompt carries the calibration-only explanation", () => {
    const text = String(plugin("expo-audio")?.microphonePermission).toLowerCase();
    expect(text).toContain("calibration");
  });
});

describe("background audio configuration (P3-03 / P3-04)", () => {
  test("expo-audio background playback is on (iOS UIBackgroundModes audio, Android media service)", () => {
    expect(plugin("expo-audio")?.enableBackgroundPlayback).toBe(true);
  });

  test("background recording stays off: the mic is for calibration only", () => {
    expect(plugin("expo-audio")?.enableBackgroundRecording).toBe(false);
  });

  test("Android declares what the foreground audio service and sync locks need", () => {
    const permissions: string[] = appJson().android.permissions;
    expect(permissions).toContain("android.permission.POST_NOTIFICATIONS");
    expect(permissions).toContain("android.permission.WAKE_LOCK");
    expect(permissions).toContain("android.permission.MODIFY_AUDIO_SETTINGS");
  });

  test("notifications are configured for the persistent Leave notification", () => {
    expect(plugin("expo-notifications")).toBeDefined();
  });
});

describe("EAS build profiles", () => {
  const eas = () => json("eas.json");

  test("has development, preview and production profiles", () => {
    expect(Object.keys(eas().build)).toEqual(
      expect.arrayContaining(["development", "preview", "production"]),
    );
  });

  test("development builds use the dev client", () => {
    expect(eas().build.development.developmentClient).toBe(true);
  });

  test("preview is internal distribution (TestFlight / internal track precursor)", () => {
    expect(eas().build.preview.distribution).toBe("internal");
  });

  test("production auto-increments build numbers and builds an Android app bundle", () => {
    expect(eas().build.production.autoIncrement).toBe(true);
    expect(eas().build.production.android.buildType).toBe("app-bundle");
  });

  test("production submits to TestFlight and the Play internal track", () => {
    const submit = eas().submit.production;
    expect(submit.android.track).toBe("internal");
    expect(submit.ios).toBeDefined();
  });

  // Aliases such as "latest" and "auto" move; a full image name pins the Xcode version.
  test("preview and production pin an iOS build image (and so Xcode) by full name", () => {
    for (const profile of ["preview", "production"]) {
      expect(eas().build[profile].ios.image).toMatch(/^macos-[a-z]+-\d+\.\d+-xcode-\d+\.\d+$/);
    }
  });

  test("preview and production use the same image so TestFlight matches what was tested", () => {
    expect(eas().build.preview.ios.image).toBe(eas().build.production.ios.image);
  });

  test("no signing secrets are committed", () => {
    const raw = readFileSync(join(root, "eas.json"), "utf8");
    expect(raw).not.toMatch(/BEGIN (RSA |EC )?PRIVATE KEY/);
    expect(raw).not.toMatch(/"serviceAccountKeyPath"\s*:\s*"[^.]/);
  });
});

describe("mobile CI workflow", () => {
  const workflow = () => readFileSync(join(repo, ".github/workflows/mobile.yml"), "utf8");

  test("checks run on pull requests touching the mobile app or core", () => {
    expect(workflow()).toContain("pull_request");
    expect(workflow()).toContain("apps/mobile/**");
    expect(workflow()).toContain("packages/core/**");
  });

  test("builds both platforms with EAS using a token secret", () => {
    const w = workflow();
    expect(w).toContain("eas build");
    expect(w).toContain("--platform ios");
    expect(w).toContain("--platform android");
    expect(w).toContain("secrets.EXPO_TOKEN");
  });

  test("store submission is manual-only", () => {
    expect(workflow()).toContain("workflow_dispatch");
    expect(workflow()).toContain("eas submit");
  });
});

describe("native audio module scaffold (Swift / Kotlin bridges)", () => {
  const mod = "modules/swarm-audio";

  test("registers an Apple and an Android module", () => {
    const cfg = json(`${mod}/expo-module.config.json`);
    expect(cfg.platforms).toEqual(expect.arrayContaining(["apple", "android"]));
    expect(cfg.apple.modules).toContain("SwarmAudioModule");
    expect(cfg.android.modules[0]).toMatch(/SwarmAudioModule$/);
  });

  test("has Swift and Kotlin sources and a typed JS entry", () => {
    expect(existsSync(join(root, mod, "ios/SwarmAudioModule.swift"))).toBe(true);
    expect(existsSync(join(root, mod, "ios/SwarmAudio.podspec"))).toBe(true);
    expect(existsSync(join(root, mod, "android/build.gradle"))).toBe(true);
    expect(existsSync(join(root, mod, "index.ts"))).toBe(true);
  });
});

describe("Android sync locks in the native module", () => {
  const kotlin = () =>
    readFileSync(
      join(
        root,
        "modules/swarm-audio/android/src/main/java/app/swarmspeaker/audio/SwarmAudioModule.kt",
      ),
      "utf8",
    );

  test("exposes acquire and release", () => {
    expect(kotlin()).toContain('Function("acquireSyncLocks")');
    expect(kotlin()).toContain('Function("releaseSyncLocks")');
  });

  test("takes a partial wake lock and a Wi-Fi lock, and drops them when the module is destroyed", () => {
    const k = kotlin();
    expect(k).toContain("PARTIAL_WAKE_LOCK");
    expect(k).toContain("createWifiLock");
    expect(k).toContain("OnDestroy");
  });

  test("can tell whether the app is already exempt from battery optimization", () => {
    expect(kotlin()).toContain('Function("isIgnoringBatteryOptimizations")');
    expect(kotlin()).toContain("isIgnoringBatteryOptimizations(");
  });

  test("the typed JS surface declares the lock functions", () => {
    const ts = readFileSync(join(root, "modules/swarm-audio/src/SwarmAudioModule.ts"), "utf8");
    expect(ts).toContain("acquireSyncLocks");
    expect(ts).toContain("releaseSyncLocks");
  });
});
