/**
 * Speakers this desktop window is currently playing to. Calibration reads it to know which
 * chirps this app must play natively instead of through the browser.
 */
let owned: readonly string[] = [];

export function setOwnedEndpoints(ids: readonly string[]): void {
  owned = [...ids];
}

export function getOwnedEndpoints(): readonly string[] {
  return owned;
}
