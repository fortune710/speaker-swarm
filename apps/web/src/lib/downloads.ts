import type { OS } from "./platform";

/**
 * Where each desktop build lives. The Tauri builds are not published yet, so
 * every platform (including the mobile ones, until store listings exist) points at the GitHub Releases page. Swap these for direct
 * installer URLs once releases ship.
 */
const RELEASES = "https://github.com/fortune710/speaker-swarm/releases/latest";

export type DownloadOS = Extract<OS, "macos" | "windows" | "linux" | "ios" | "android">;

export const DOWNLOADS: Record<DownloadOS, { label: string; detail: string; href: string }> = {
  macos: { label: "macOS", detail: "Apple Silicon & Intel", href: RELEASES },
  windows: { label: "Windows", detail: "Windows 10 and later", href: RELEASES },
  linux: { label: "Linux", detail: "AppImage & .deb", href: RELEASES },
  ios: { label: "iOS", detail: "iPhone & iPad", href: RELEASES },
  android: { label: "Android", detail: "Android 8 and later", href: RELEASES },
};
