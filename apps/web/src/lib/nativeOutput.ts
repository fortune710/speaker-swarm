import { isDesktopOS, type OS } from "./platform";

/** Native Bluetooth speaker output exists only in the desktop app, never on web or mobile. */
export function canUseNativeOutput(a: { isTauri: boolean; os: OS }): boolean {
  return a.isTauri && isDesktopOS(a.os);
}

/** Largest manual nudge the UI offers; calibration may set larger values. */
export const NUDGE_STEP_MS = 10;
