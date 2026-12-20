import type { SFSymbol } from "expo-symbols";

/** Extra bottom padding so content clears the floating glass tab bar. */
export const TAB_BAR_CLEARANCE = 112;

/** Window width at which the sidebar widens, like the web `xl` breakpoint (250 -> 288 px). */
const WIDE_MIN_WIDTH = 1180;

/** iPad swaps the floating tab bar for the web's left sidebar; iPhone and Android keep the bar. */
export function usesSidebar(os: string, isPad: boolean): boolean {
  return os === "ios" && isPad;
}

export function sidebarWidth(windowWidth: number): number {
  return windowWidth >= WIDE_MIN_WIDTH ? 288 : 250;
}

/** Width left for the screen beside the sidebar. */
export function contentWidth(windowWidth: number): number {
  return windowWidth - sidebarWidth(windowWidth);
}

export function tabBarClearance(hasTabBar: boolean, bottomInset: number): number {
  return hasTabBar ? TAB_BAR_CLEARANCE + bottomInset : 0;
}

export interface NavItem {
  /** The tab route's name. */
  name: "index" | "host" | "room" | "settings";
  label: string;
  href: "/" | "/host" | "/room" | "/settings";
  symbol: SFSymbol;
}

/** The four screens, in tab order. The sidebar links to the same routes the tab bar does. */
export const NAV_ITEMS: readonly NavItem[] = [
  { name: "index", label: "Join", href: "/", symbol: "qrcode.viewfinder" },
  { name: "host", label: "Host", href: "/host", symbol: "dot.radiowaves.left.and.right" },
  { name: "room", label: "Room", href: "/room", symbol: "square.grid.3x3.fill" },
  { name: "settings", label: "Settings", href: "/settings", symbol: "gearshape.fill" },
];

export function roomCardSummary(speakers: number): string {
  return `${speakers} speaker${speakers === 1 ? "" : "s"} · Live`;
}

/** Which nav item is focused, from `useSegments()` (the tab group's bare root is Join). */
export function activeNavName(segments: readonly string[]): NavItem["name"] {
  const last = segments[segments.length - 1];
  const hit = NAV_ITEMS.find((i) => i.name === last);
  return hit ? hit.name : "index";
}
