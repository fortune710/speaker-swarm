import { describe, expect, test } from "bun:test";
import { detectPlatform, detectPlatformSync, isDesktopOS } from "./platform";

const UA = {
  mac: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15",
  win: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/120.0 Safari/537.36",
  linux: "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/120.0 Safari/537.36",
  android: "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 Chrome/120.0 Mobile Safari/537.36",
  iphone: "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Version/17.0 Mobile/15E148 Safari/604.1",
  chromeos: "Mozilla/5.0 (X11; CrOS x86_64 14541.0.0) AppleWebKit/537.36 Chrome/120.0 Safari/537.36",
};

describe("detectPlatformSync", () => {
  test("desktop user agents", () => {
    expect(detectPlatformSync({ userAgent: UA.mac, platform: "MacIntel" }).os).toBe("macos");
    expect(detectPlatformSync({ userAgent: UA.win, platform: "Win32" }).os).toBe("windows");
    expect(detectPlatformSync({ userAgent: UA.linux, platform: "Linux x86_64" }).os).toBe("linux");
  });

  test("Android is not mistaken for Linux", () => {
    expect(detectPlatformSync({ userAgent: UA.android, platform: "Linux armv8l" }).os).toBe("android");
  });

  test("iPhone is iOS, not macOS", () => {
    expect(detectPlatformSync({ userAgent: UA.iphone, platform: "iPhone" }).os).toBe("ios");
  });

  test("iPadOS posing as a Mac is iOS thanks to multi-touch", () => {
    expect(detectPlatformSync({ userAgent: UA.mac, platform: "MacIntel", maxTouchPoints: 5 }).os).toBe("ios");
    expect(detectPlatformSync({ userAgent: UA.mac, platform: "MacIntel", maxTouchPoints: 0 }).os).toBe("macos");
  });

  test("userAgentData.platform wins over the legacy string", () => {
    expect(
      detectPlatformSync({ userAgent: UA.linux, platform: "Linux x86_64", userAgentData: { platform: "Windows" } }).os,
    ).toBe("windows");
  });

  test("ChromeOS and empty navigators are unknown", () => {
    expect(detectPlatformSync({ userAgent: UA.chromeos, platform: "Linux x86_64" }).os).toBe("linux");
    expect(detectPlatformSync({}).os).toBe("unknown");
  });
});

describe("detectPlatform (client hints)", () => {
  test("reports Apple Silicon from high-entropy hints", async () => {
    const info = await detectPlatform({
      userAgent: UA.mac,
      userAgentData: { platform: "macOS", getHighEntropyValues: async () => ({ platform: "macOS", architecture: "arm" }) },
    });
    expect(info).toEqual({ os: "macos", arch: "arm" });
  });

  test("reports Windows x86", async () => {
    const info = await detectPlatform({
      userAgent: UA.win,
      userAgentData: { getHighEntropyValues: async () => ({ platform: "Windows", architecture: "x86" }) },
    });
    expect(info).toEqual({ os: "windows", arch: "x86" });
  });

  test("falls back to the sync guess when hints reject", async () => {
    const info = await detectPlatform({
      userAgent: UA.win,
      userAgentData: { getHighEntropyValues: async () => { throw new Error("denied"); } },
    });
    expect(info.os).toBe("windows");
  });

  test("falls back when hints are unavailable (Safari/Firefox)", async () => {
    expect((await detectPlatform({ userAgent: UA.mac, platform: "MacIntel" })).os).toBe("macos");
  });

  test("keeps the iPadOS correction when hints say macOS", async () => {
    const info = await detectPlatform({
      userAgent: UA.mac,
      platform: "MacIntel",
      maxTouchPoints: 5,
      userAgentData: { getHighEntropyValues: async () => ({ platform: "macOS" }) },
    });
    expect(info.os).toBe("ios");
  });
});

test("isDesktopOS", () => {
  expect(isDesktopOS("macos")).toBe(true);
  expect(isDesktopOS("android")).toBe(false);
  expect(isDesktopOS("unknown")).toBe(false);
});
