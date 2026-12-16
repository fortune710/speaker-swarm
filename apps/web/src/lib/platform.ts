export type OS = "macos" | "windows" | "linux" | "ios" | "android" | "unknown";
export type Arch = "arm" | "x86";

export interface PlatformInfo {
  os: OS;
  arch?: Arch;
}

/** The slice of `navigator` that detection reads, so tests can inject it. */
export interface NavigatorLike {
  userAgent?: string;
  platform?: string;
  maxTouchPoints?: number;
  userAgentData?: {
    platform?: string;
    mobile?: boolean;
    getHighEntropyValues?: (hints: string[]) => Promise<{
      platform?: string;
      architecture?: string;
    }>;
  };
}

export const DESKTOP_OS: readonly OS[] = ["macos", "windows", "linux"];

export function isDesktopOS(os: OS): boolean {
  return DESKTOP_OS.includes(os);
}

function fromPlatformString(raw: string | undefined): OS {
  const p = (raw ?? "").toLowerCase();
  if (!p) return "unknown";
  if (p.includes("android")) return "android";
  if (p.includes("iphone") || p.includes("ipad") || p.includes("ipod") || p === "ios") return "ios";
  if (p.includes("mac")) return "macos";
  if (p.includes("win")) return "windows";
  if (p.includes("cros") || p.includes("chrome os")) return "unknown";
  if (p.includes("linux") || p.includes("x11")) return "linux";
  return "unknown";
}

function archFrom(raw: string | undefined): Arch | undefined {
  const a = (raw ?? "").toLowerCase();
  if (a.startsWith("arm")) return "arm";
  if (a.startsWith("x86")) return "x86";
  return undefined;
}

/**
 * Synchronous best guess from the user agent string and legacy `platform`.
 * Mobile is checked before desktop because Android UAs contain "Linux" and
 * iPadOS reports itself as a Mac (distinguished by multi-touch).
 */
export function detectPlatformSync(nav: NavigatorLike): PlatformInfo {
  const ua = nav.userAgent ?? "";
  if (/android/i.test(ua)) return { os: "android" };
  if (/iphone|ipad|ipod/i.test(ua)) return { os: "ios" };

  const hinted = fromPlatformString(nav.userAgentData?.platform);
  const legacy = fromPlatformString(nav.platform);
  const fromUa = /windows/i.test(ua)
    ? "windows"
    : /mac os x|macintosh/i.test(ua)
      ? "macos"
      : /cros/i.test(ua)
        ? "unknown"
        : /linux|x11/i.test(ua)
          ? "linux"
          : "unknown";

  let os: OS = hinted !== "unknown" ? hinted : legacy !== "unknown" ? legacy : fromUa;

  if (os === "macos" && (nav.maxTouchPoints ?? 0) > 1) os = "ios";
  return { os };
}

/**
 * Full detection. Chromium's high-entropy client hints give the real OS and
 * CPU architecture; everything else falls back to the sync guess.
 */
export async function detectPlatform(nav: NavigatorLike): Promise<PlatformInfo> {
  const base = detectPlatformSync(nav);
  const get = nav.userAgentData?.getHighEntropyValues;
  if (!get) return base;
  try {
    const values = await get.call(nav.userAgentData, ["platform", "architecture"]);
    const os = fromPlatformString(values.platform);
    const arch = archFrom(values.architecture);
    if (os === "unknown") return { ...base, arch };
    // Keep the iPadOS-as-Mac correction from the sync pass.
    if (os === "macos" && base.os === "ios") return { os: "ios" };
    return { os, arch };
  } catch {
    return base;
  }
}

export const OS_LABEL: Record<OS, string> = {
  macos: "macOS",
  windows: "Windows",
  linux: "Linux",
  ios: "iOS",
  android: "Android",
  unknown: "your device",
};

/**
 * Best guess at what kind of speaker a browser is, from its user agent. Zone presets use it to
 * decide who plays the bass, so an unreadable agent counts as a phone (no bass is the safe side).
 * The host can override it per device.
 */
export function guessSpeakerType(nav: NavigatorLike): "phone" | "tablet" | "laptop" {
  const ua = nav.userAgent ?? "";
  if (/ipad/i.test(ua)) return "tablet";
  if (/iphone|ipod/i.test(ua)) return "phone";
  if (/android/i.test(ua)) return /mobile/i.test(ua) ? "phone" : "tablet";
  // iPadOS reports itself as a Mac; only multi-touch gives it away.
  if (/macintosh|mac os x/i.test(ua) && (nav.maxTouchPoints ?? 0) > 1) return "tablet";
  if (/windows|macintosh|mac os x|linux|x11|cros/i.test(ua)) return "laptop";
  return "phone";
}
